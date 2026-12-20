import { seedUsers, type SeedUser } from "@/lib/auth/seed-users";

/**
 * The seed accounts' passwords, by seed user id, for local demo sign-in only.
 * src/auth.ts imports this module behind a NODE_ENV test that `next build` removes,
 * and next.config.ts keeps it out of the build's traces, so no deployment carries
 * them. `npm run prod:check` checks it.
 */
export const seedPasswords: Readonly<Record<string, string>> = {
  "user-admin": "admin-dev",
  "user-operator": "operator-dev",
  "user-client": "client-dev",
};

export const findSeedUser = (
  email: string,
  password: string,
): SeedUser | undefined =>
  seedUsers.find(
    (user) => user.email === email && seedPasswords[user.id] === password,
  );
