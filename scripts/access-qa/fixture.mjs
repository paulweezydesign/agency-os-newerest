import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const SEED_USERS = "src/lib/auth/seed-users.ts";
const SEED_MARKER = "  {\n    id: \"user-client\",";
// Candidates from 90cb267 on keep the seed passwords here, by seed user id, and none in
// seed-users.ts. Older ones, such as run.sh's default, have no such file.
const DEMO_CREDENTIALS = "src/lib/demo/demo-credentials.ts";
const PASSWORD_MARKER = "  \"user-client\": ";

const insertBefore = (source, marker, entry) => {
  const parts = source.split(marker);
  assert.equal(parts.length, 2, "Seed structure changed; stop without starting");
  return parts.join(`  ${entry},\n${marker}`);
};

/**
 * Adds a development-only seed account, with its password, to the archived
 * candidate in `app`. Returns a function that puts the seed files back as they were.
 * @param {string} app
 * @param {{ id: string, email: string, password: string, role: string, tenantId: string, name: string }} account
 */
export async function addSeedUser(app, account) {
  const seedFile = path.join(app, SEED_USERS), credentialsFile = path.join(app, DEMO_CREDENTIALS);
  const seedSource = await readFile(seedFile, "utf8");
  const credentialsSource = await readFile(credentialsFile, "utf8").catch(error => { if (error.code !== "ENOENT") throw error; });
  const { password, ...user } = account;
  const edits = credentialsSource === undefined
    ? [[seedFile, seedSource, insertBefore(seedSource, SEED_MARKER, JSON.stringify(account))]]
    : [[seedFile, seedSource, insertBefore(seedSource, SEED_MARKER, JSON.stringify(user))],
      [credentialsFile, credentialsSource, insertBefore(credentialsSource, PASSWORD_MARKER, `${JSON.stringify(user.id)}: ${JSON.stringify(password)}`)]];
  for (const [file, , edited] of edits) await writeFile(file, edited);
  return async () => { for (const [file, original] of edits) await writeFile(file, original); };
}
