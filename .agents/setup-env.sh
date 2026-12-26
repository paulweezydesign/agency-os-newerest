#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"

MONGODB_TEST_URI_EXPORT='export MONGODB_TEST_URI="mongodb://127.0.0.1:27017/agencyos_test?directConnection=true"'
NEXT_TELEMETRY_EXPORT='export NEXT_TELEMETRY_DISABLED=1'

SUDO=""
if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
fi

# Ensure non-interactive shells load exports from ~/.bashrc.
touch "$HOME/.bashrc"
sed -i '/case \$- in/,/esac/d' "$HOME/.bashrc" 2>/dev/null || true
grep -qxF "$MONGODB_TEST_URI_EXPORT" "$HOME/.bashrc" || echo "$MONGODB_TEST_URI_EXPORT" >> "$HOME/.bashrc"
grep -qxF "$NEXT_TELEMETRY_EXPORT" "$HOME/.bashrc" || echo "$NEXT_TELEMETRY_EXPORT" >> "$HOME/.bashrc"

# Install MongoDB 8.0 (mongodb-org-server) if mongod is missing.
if ! command -v mongod >/dev/null 2>&1; then
  CODENAME="$(. /etc/os-release 2>/dev/null && echo "${VERSION_CODENAME:-noble}" || echo "noble")"
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get update
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ca-certificates curl gnupg
  curl -fsSL https://www.mongodb.org/static/pgp/server-8.0.asc \
    | $SUDO gpg --batch --yes --dearmor -o /usr/share/keyrings/mongodb-server-8.0.gpg
  echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-8.0.gpg ] https://repo.mongodb.org/apt/ubuntu ${CODENAME}/mongodb-org/8.0 multiverse" \
    | $SUDO tee /etc/apt/sources.list.d/mongodb-org-8.0.list >/dev/null
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get update
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y mongodb-org-server
fi

# Configure MongoDB as single-member replica set rs0 and ensure it is running.
if command -v systemctl >/dev/null 2>&1 && systemctl is-system-running >/dev/null 2>&1 && [ -f /etc/mongod.conf ]; then
  if ! grep -Eq '^[[:space:]]*replSetName:[[:space:]]*rs0([[:space:]]|$)' /etc/mongod.conf; then
    $SUDO python3 - <<'PY'
from pathlib import Path
import re

p = Path("/etc/mongod.conf")
text = p.read_text()
text = re.sub(r"(?m)^replication:.*\n(?:[ \t]+.*\n)*", "", text)
text = re.sub(r"(?m)^#replication:.*\n", "", text)
if not text.endswith("\n"):
    text += "\n"
text += "\nreplication:\n  replSetName: rs0\n"
p.write_text(text)
PY
    $SUDO systemctl enable mongod
    $SUDO systemctl restart mongod
  elif ! systemctl is-active --quiet mongod; then
    $SUDO systemctl enable --now mongod
  fi
else
  # Fallback when systemd is unavailable.
  PORT_OPEN="$(python3 - <<'PY'
import socket
s = socket.socket()
s.settimeout(1)
try:
    s.connect(("127.0.0.1", 27017))
    print("yes")
except OSError:
    print("no")
finally:
    s.close()
PY
)"
  if [ "$PORT_OPEN" != "yes" ]; then
    MONGO_DATA_DIR="$HOME/.local/share/agencyos-mongodb"
    mkdir -p "$MONGO_DATA_DIR"
    mongod \
      --dbpath "$MONGO_DATA_DIR" \
      --logpath "$MONGO_DATA_DIR/mongod.log" \
      --port 27017 \
      --bind_ip 127.0.0.1 \
      --replSet rs0 \
      --fork
  fi
fi

# Install npm dependencies when node_modules is missing or lockfile changed.
LOCK_STAMP="node_modules/.env-setup-lock.sha256"
LOCK_HASH="$(sha256sum package-lock.json | awk '{print $1}')"
if [ ! -d node_modules ] || [ ! -f "$LOCK_STAMP" ] || [ "$(cat "$LOCK_STAMP")" != "$LOCK_HASH" ]; then
  npm ci --no-audit --no-fund
  mkdir -p node_modules
  echo "$LOCK_HASH" > "$LOCK_STAMP"
fi

# Idempotently initiate MongoDB replica set rs0 and wait for writable primary.
node -e '
const { MongoClient } = require("mongodb");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const uri = "mongodb://127.0.0.1:27017/?directConnection=true";
  let client;
  for (let i = 0; i < 30 && !client; i++) {
    const attempt = new MongoClient(uri, { serverSelectionTimeoutMS: 2000 });
    try { await attempt.db("admin").command({ ping: 1 }); client = attempt; }
    catch { await attempt.close().catch(() => {}); await sleep(1000); }
  }
  if (!client) throw new Error("MongoDB did not answer a ping within 30 seconds.");
  const admin = () => client.db("admin");
  const current = await admin().command({ hello: 1 });
  if (current.isWritablePrimary && current.setName === "rs0") {
    console.log("Replica set rs0 already active and writable primary.");
    await client.close();
    return;
  }
  try {
    await admin().command({ replSetInitiate: { _id: "rs0", members: [{ _id: 0, host: "127.0.0.1:27017" }] } });
  } catch (err) {
    if (err.code !== 23) throw err;
  }
  for (let i = 0; i < 60; i++) {
    const hello = await admin().command({ hello: 1 });
    if (hello.isWritablePrimary) {
      console.log("Replica set rs0 initiated and writable primary.");
      await client.close();
      return;
    }
    await sleep(1000);
  }
  throw new Error("MongoDB did not become a writable primary within 60 seconds.");
})().catch((err) => { console.error(err); process.exit(1); });
'

# Ensure Playwright Chromium matches the installed playwright package.
if ! node -e 'const fs=require("node:fs"); const {chromium}=require("playwright"); process.exit(fs.existsSync(chromium.executablePath()) ? 0 : 1)'; then
  npx playwright install chromium
fi

# Create local gitignored .env.local with a generated secret if absent.
if [ ! -f .env.local ]; then
  SECRET="$(node -e 'console.log(require("node:crypto").randomBytes(32).toString("base64"))')"
  cp .env.example .env.local
  python3 - "$SECRET" <<'PY'
from pathlib import Path
import sys

secret = sys.argv[1]
p = Path(".env.local")
lines = []
for line in p.read_text().splitlines():
    if line.startswith("AUTH_SECRET="):
        lines.append(f"AUTH_SECRET={secret}")
    elif line.startswith("MONGODB_URI="):
        lines.append("MONGODB_URI=mongodb://127.0.0.1:27017/agencyos?directConnection=true")
    elif line.startswith("AGENCYOS_ENABLE_DEMO_AUTH="):
        lines.append("AGENCYOS_ENABLE_DEMO_AUTH=true")
    else:
        lines.append(line)
p.write_text("\n".join(lines) + "\n")
PY
  chmod 600 .env.local
fi
