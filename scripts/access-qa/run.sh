#!/usr/bin/env bash
# Disposable role/tenant QA. No network access is required after dependencies are present.
set -euo pipefail
umask 077
repo=$(git -C "${1:?Usage: bash run.sh /path/to/checkout /path/to/mongod [candidate-sha]}" rev-parse --show-toplevel)
mongod=$(realpath "${2:?Pass the absolute path to an installed MongoDB binary}")
candidate=${3:-1edcd47d72b613107f0326ed920d556b4b6fe78f}
[[ "$candidate" =~ ^[0-9a-f]{40}$ && -x "$mongod" && -x "$repo/node_modules/.bin/next" ]] || exit 2
git -C "$repo" cat-file -e "$candidate^{commit}"
driver=$(cd "$(dirname "$0")" && pwd)/run.mjs
temp=$(mktemp -d "${TMPDIR:-/tmp}/agencyos-access-qa.XXXXXXXX")
trap 'rm -rf -- "$temp"' EXIT
mkdir "$temp/app" "$temp/db" "$temp/home"
git -C "$repo" archive "$candidate" | tar -x -C "$temp/app"
if find "$temp/app" -maxdepth 1 -type f -name '.env*' ! -name '.env.example' -print -quit | grep -q .; then
  printf 'Refusing to run: the archived candidate includes a Next.js environment file.\n' >&2
  exit 2
fi
ln -s "$repo/node_modules" "$temp/app/node_modules"
printf 'Application candidate: %s\n' "$candidate"
node "$driver" "$temp" "$mongod"
