import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

const root = path.dirname(fileURLToPath(import.meta.url));

// Only what the evals need from .env / .env.local: the model key and eval settings.
const fromFiles = loadEnv("", root, ["OPENAI_API_KEY", "MASTRA_MODEL", "EVAL_"]);

/**
 * Agent evals call the real model, so they are kept out of `npm test` and the
 * build: run them with `npm run eval:pm`.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/testing/evals/**/*.eval.ts"],
    testTimeout: 30 * 60 * 1000,
    env: { ...fromFiles, ...pick(process.env) },
  },
  resolve: {
    alias: {
      "@": path.resolve(root, "./src"),
    },
  },
});

function pick(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" &&
        (entry[0] === "OPENAI_API_KEY" || entry[0] === "MASTRA_MODEL" || entry[0].startsWith("EVAL_")),
    ),
  );
}
