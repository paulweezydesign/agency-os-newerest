import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({
  baseDirectory: dirname(fileURLToPath(import.meta.url)),
});

/** @type {import("eslint").Linter.Config[]} */
const eslintConfig = [
  {
    ignores: [".next/**", "node_modules/**", "src/app/.well-known/workflow/**", ".swc/**", "apps/**"],
  },
  ...compat.extends("next/core-web-vitals"),
];

export default eslintConfig;
