import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { seedUsers } from "@/lib/auth/seed-users";
import { seedPasswords } from "@/lib/demo/demo-credentials";
import { addSeedUser } from "../../../scripts/access-qa/fixture.mjs";

const SEED_USERS = "src/lib/auth/seed-users.ts";
const DEMO_CREDENTIALS = "src/lib/demo/demo-credentials.ts";
const repo = path.resolve(__dirname, "../../..");
const today = {
  [SEED_USERS]: readFileSync(path.join(repo, SEED_USERS), "utf8"),
  [DEMO_CREDENTIALS]: readFileSync(path.join(repo, DEMO_CREDENTIALS), "utf8"),
};

// src/lib/auth/seed-users.ts before 90cb267, as in run.sh's default candidate, cut down to one account.
const BEFORE_SPLIT = `export type SeedUser = {
  id: string;
  email: string;
  password: string;
  role: "admin" | "agent-operator" | "client";
  tenantId: string;
  name: string;
};

export const seedUsers: readonly SeedUser[] = [
  {
    id: "user-client",
    email: "client@agencyos.local",
    password: "placeholder-before-split",
    role: "client",
    tenantId: "tenant-default",
    name: "Acme Client",
  },
] as const;

export const findSeedUser = (email: string, password: string): SeedUser | undefined =>
  seedUsers.find((user) => user.email === email && user.password === password);
`;

// The second-tenant operator scripts/access-qa/run.mjs signs in as; its password is random there.
const operator = {
  id: "qa-other-operator", email: "qa-other-operator@example.test", role: "agent-operator",
  tenantId: "qa-tenant-b", name: "Fictional other-tenant operator",
} as const;
const password = "access-qa-test-only";

const candidates: string[] = [];

/** A candidate folder holding only the given files, as run.sh archives one. */
const candidate = async (files: Record<string, string>) => {
  const app = await mkdtemp(path.join(tmpdir(), "access-qa-fixture-test-"));
  candidates.push(app);
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(app, file)), { recursive: true });
    await writeFile(path.join(app, file), text);
  }
  return app;
};

const read = (app: string, file: string) => readFile(path.join(app, file), "utf8");

/** The candidate's seed modules as `next dev` loads them there: its demo-credentials.ts reads its own seed-users.ts. */
const loadSeedModules = async (app: string) => {
  const seedModule = await import(path.join(app, SEED_USERS));
  vi.doMock("@/lib/auth/seed-users", () => seedModule);
  const credentialsModule = await import(path.join(app, DEMO_CREDENTIALS));
  return { seedUsers: seedModule.seedUsers, findSeedUser: credentialsModule.findSeedUser };
};

afterEach(async () => {
  vi.doUnmock("@/lib/auth/seed-users");
  await Promise.all(candidates.splice(0).map((app) => rm(app, { recursive: true, force: true })));
});

describe("access QA fixture", () => {
  it("adds the second-tenant operator to seedUsers without a password, and its password to seedPasswords, so it signs in as itself", async () => {
    const app = await candidate(today);

    await addSeedUser(app, { ...operator, password });

    const fixture = await loadSeedModules(app);
    expect(fixture.findSeedUser(operator.email, password)).toEqual(operator);
    expect(fixture.seedUsers).toContainEqual(operator);
    for (const user of seedUsers) {
      expect(fixture.findSeedUser(user.email, seedPasswords[user.id])).toEqual(user);
    }
  });

  it("writes the operator's password into demo-credentials.ts only, and puts both files back afterwards", async () => {
    const app = await candidate(today);

    const restore = await addSeedUser(app, { ...operator, password });
    expect(await read(app, SEED_USERS)).not.toContain(password);
    expect(await read(app, DEMO_CREDENTIALS)).toContain(password);
    await restore();

    expect(await read(app, SEED_USERS)).toBe(today[SEED_USERS]);
    expect(await read(app, DEMO_CREDENTIALS)).toBe(today[DEMO_CREDENTIALS]);
  });

  it("keeps the password in seed-users.ts for a candidate from before 90cb267, such as run.sh's default", async () => {
    const app = await candidate({ [SEED_USERS]: BEFORE_SPLIT });

    const restore = await addSeedUser(app, { ...operator, password });

    const fixture = await import(path.join(app, SEED_USERS));
    expect(fixture.findSeedUser(operator.email, password)).toEqual({ ...operator, password });
    await expect(stat(path.join(app, DEMO_CREDENTIALS))).rejects.toThrow(/ENOENT/);
    await restore();
    expect(await read(app, SEED_USERS)).toBe(BEFORE_SPLIT);
  });

  it("stops before writing anything when either seed file has changed shape", async () => {
    for (const changed of [
      { ...today, [SEED_USERS]: today[SEED_USERS].replace('id: "user-client"', 'id: "user-portal"') },
      { ...today, [DEMO_CREDENTIALS]: today[DEMO_CREDENTIALS].replace('"user-client":', '"user-portal":') },
    ]) {
      const app = await candidate(changed);

      await expect(addSeedUser(app, { ...operator, password })).rejects.toThrow(/Seed structure changed/);
      expect(await read(app, SEED_USERS)).toBe(changed[SEED_USERS]);
      expect(await read(app, DEMO_CREDENTIALS)).toBe(changed[DEMO_CREDENTIALS]);
    }
  });
});
