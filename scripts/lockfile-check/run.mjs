// Fails when the repository gains a second package manager or a package
// without a lockfile. npm is the one package manager (the v1 brief's
// maintenance constraint): every package root — the repository and
// apps/client — keeps a committed package-lock.json that CI installs with
// `npm ci`, and no yarn, pnpm or bun lockfile exists.
//
//   npm run check:lockfiles
import { access, readFile } from "node:fs/promises";

const ROOTS = [".", "apps/client"];
const EXPECTED = "package-lock.json";
const FORBIDDEN = ["npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "bun.lock"];

const exists = (path) => access(path).then(() => true, () => false);

const problems = [];
for (const root of ROOTS) {
  const lockfile = `${root}/${EXPECTED}`;
  if (!(await exists(lockfile))) {
    problems.push(`${lockfile} is missing; commit it so CI installs the pinned dependencies.`);
  }
  for (const other of FORBIDDEN) {
    if (await exists(`${root}/${other}`)) {
      problems.push(`${root}/${other} exists; npm is the only package manager here.`);
    }
  }
  const pkg = JSON.parse(await readFile(`${root}/package.json`, "utf8"));
  if (!pkg.name) problems.push(`${root}/package.json has no name.`);
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log("One package manager (npm). Lockfiles committed: ./package-lock.json, apps/client/package-lock.json.");
