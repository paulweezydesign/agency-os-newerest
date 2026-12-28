// Bundles the worker (src/worker) into dist/worker for its own deployment.
// The control plane is built and deployed separately by `next build`.
//
//   node scripts/worker/build.mjs
//
// Packages stay external and load from node_modules at run time, so the
// image installs production dependencies from package-lock.json. The build
// fails if the bundle imports the Next.js app or React: the worker must
// start without them.
import { rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const outdir = path.join(root, "dist/worker");

const FORBIDDEN = /^(next|next-auth|react|react-dom|@\/app|@\/components)(\/|$)/;

await rm(outdir, { recursive: true, force: true });

const result = await build({
  absWorkingDir: root,
  entryPoints: { main: "src/worker/main.ts", enqueue: "src/worker/enqueue-cli.ts" },
  outdir,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  tsconfig: "tsconfig.json",
  sourcemap: true,
  metafile: true,
  logLevel: "warning",
});

const outputs = Object.values(result.metafile.outputs);
const forbidden = outputs
  .flatMap((output) => output.imports)
  .filter((entry) => entry.external && FORBIDDEN.test(entry.path))
  .map((entry) => entry.path);
const sources = outputs.flatMap((output) => Object.keys(output.inputs));
const appSources = sources.filter((source) => /^src\/(app|components)\//.test(source));

if (forbidden.length > 0 || appSources.length > 0) {
  console.error(
    `The worker bundle must not depend on the Next.js app. It imports: ${[...new Set([...forbidden, ...appSources])].join(", ")}`,
  );
  process.exit(1);
}

const packages = [
  ...new Set(
    outputs
      .flatMap((output) => output.imports)
      .filter((entry) => entry.external && !entry.path.startsWith("node:"))
      .map((entry) => entry.path),
  ),
].sort();
console.log(
  `Built dist/worker (main.mjs, enqueue.mjs) from ${new Set(sources).size} source files; packages loaded at run time: ${packages.join(", ")}`,
);
