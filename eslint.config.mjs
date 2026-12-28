import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({
  baseDirectory: dirname(fileURLToPath(import.meta.url)),
});

/** @type {import("eslint").Linter.Config[]} */
const eslintConfig = [
  {
    ignores: [".next/**", "node_modules/**", "src/app/.well-known/workflow/**", ".swc/**", "apps/**", "dist/**"],
  },
  ...compat.extends("next/core-web-vitals"),
  {
    // The worker deploys on its own, without the Next.js app or React.
    files: ["src/worker/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/app/**", "@/components/**", "next/**", "next-auth/**", "react", "react-dom"],
              message: "The worker runs without the Next.js app; share code through src/contracts and src/lib instead.",
            },
          ],
        },
      ],
    },
  },
  {
    // The control plane shares contracts and the queue with the worker, never its runtime.
    files: ["src/app/**", "src/components/**", "src/mastra/**", "src/lib/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/worker/**"],
              message: "The control plane queues jobs through src/lib/worker-queue; it does not import the worker's runtime.",
            },
          ],
        },
      ],
    },
  },
];

export default eslintConfig;
