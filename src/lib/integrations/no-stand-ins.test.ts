import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Runtime code never constructs a stand-in (ADR-0010). Test doubles live in
 * `*.fake.ts` files, in `testing/` directories, or as `createInMemory*`
 * factories beside a repository port; only tests may reach any of them.
 */

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const SOURCE_DIR = path.join(ROOT, "src");
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const FAKE_MODULE = /\.fake(\.[cm]?[jt]sx?)?$/;
const IN_MEMORY_FACTORY = /^createInMemory[A-Z]\w*$/;

/**
 * The one exception (ADR-0011): the eval sandbox. Files here may import the
 * agent evals under src/testing/evals/, which build a throwaway in-memory
 * AgencyOS per test chat. Nothing else, and nothing else from testing/.
 */
const EVAL_SANDBOX_DIR = path.join("src", "lib", "evals");
const EVAL_SANDBOX_IMPORT = /^(@\/testing\/evals\/|(\.\.\/)+testing\/evals\/)/;

const isAllowedEvalSandboxImport = (file: string, specifier: string): boolean =>
  path.dirname(file) === EVAL_SANDBOX_DIR && EVAL_SANDBOX_IMPORT.test(specifier);

type Finding = { line: number; reason: string };

const segmentsOf = (file: string): string[] => file.split(/[\\/]/);

/** Whether a file under src/ ships in the app, rather than only in tests. */
const isRuntimeSource = (relativePath: string): boolean =>
  SOURCE_FILE.test(relativePath) &&
  !relativePath.endsWith(".d.ts") &&
  !TEST_FILE.test(relativePath) &&
  !FAKE_MODULE.test(relativePath) &&
  !segmentsOf(path.dirname(relativePath)).includes("testing");

/** The repository-relative target of a specifier, or null for a package. */
const resolveSpecifier = (specifier: string, fromFile: string): string | null => {
  if (specifier.startsWith("@/")) {
    return path.join("src", specifier.slice(2));
  }
  if (specifier.startsWith(".")) {
    return path.join(path.dirname(fromFile), specifier);
  }
  return null;
};

const standInReason = (specifier: string, fromFile: string): string | null => {
  const target = resolveSpecifier(specifier, fromFile);
  if (target === null) return null;
  if (FAKE_MODULE.test(target)) return `imports the test double "${specifier}"`;
  if (segmentsOf(target).includes("testing")) {
    return `imports the test-only module "${specifier}"`;
  }
  return null;
};

const isDeclarationName = (node: ts.Identifier): boolean => {
  const parent = node.parent;
  return (
    (ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent)) &&
    parent.name === node
  );
};

const moduleSpecifierOf = (node: ts.Node): ts.Expression | undefined => {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return node.moduleSpecifier;
  }
  if (
    ts.isImportEqualsDeclaration(node) &&
    ts.isExternalModuleReference(node.moduleReference)
  ) {
    return node.moduleReference.expression;
  }
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"))
  ) {
    return node.arguments[0];
  }
  return undefined;
};

/** Every place a source file reaches a stand-in, by line. */
const findStandIns = (relativePath: string, sourceText: string): Finding[] => {
  const source = ts.createSourceFile(
    relativePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
  );
  const findings: Finding[] = [];
  const report = (node: ts.Node, reason: string) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    findings.push({ line: line + 1, reason });
  };

  const visit = (node: ts.Node): void => {
    const specifier = moduleSpecifierOf(node);
    if (
      specifier !== undefined &&
      ts.isStringLiteralLike(specifier) &&
      !isAllowedEvalSandboxImport(relativePath, specifier.text)
    ) {
      const reason = standInReason(specifier.text, relativePath);
      if (reason !== null) report(specifier, reason);
    }
    if (
      ts.isIdentifier(node) &&
      IN_MEMORY_FACTORY.test(node.text) &&
      !isDeclarationName(node)
    ) {
      report(node, `uses the in-memory factory ${node.text}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
};

const listSourceFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? listSourceFiles(full) : [path.relative(ROOT, full)];
  });

describe("no stand-ins in runtime code", () => {
  const runtimeFiles = listSourceFiles(SOURCE_DIR).filter(isRuntimeSource);

  it("scans the factories that choose between a real adapter and nothing", () => {
    expect(runtimeFiles).toEqual(
      expect.arrayContaining([
        path.join("src", "lib", "email", "get-resend-client.ts"),
        path.join("src", "lib", "stripe", "get-stripe-client.ts"),
        path.join("src", "lib", "monday-sync", "get-monday-client.ts"),
        path.join("src", "app", "api", "webhooks", "stripe", "route.ts"),
      ]),
    );
  });

  it("finds no runtime file that imports a fake or a testing/ module, or builds an in-memory repository", () => {
    const violations = runtimeFiles.flatMap((file) =>
      findStandIns(file, readFileSync(path.join(ROOT, file), "utf8")).map(
        ({ line, reason }) => `${file}:${line} ${reason}`,
      ),
    );

    expect(violations).toEqual([]);
  });
});

describe("the eval sandbox exception", () => {
  const sandboxFile = path.join("src", "lib", "evals", "run-pm-evals.ts");
  const otherFile = path.join("src", "lib", "agents", "get-project-manager-agent.ts");
  const evalImport = 'import { runPmSuite } from "@/testing/evals/pm/run-suite";';

  it("lets the eval sandbox import the agent evals", () => {
    expect(findStandIns(sandboxFile, evalImport)).toEqual([]);
  });

  it("still flags the evals anywhere else, and other testing modules in the sandbox", () => {
    expect(findStandIns(otherFile, evalImport)).toHaveLength(1);
    expect(
      findStandIns(sandboxFile, 'import { x } from "@/lib/integrations/testing/scripted-fetch";'),
    ).toHaveLength(1);
    expect(
      findStandIns(sandboxFile, "const tasks = createInMemoryTaskRepository();"),
    ).toHaveLength(1);
  });
});

describe("isRuntimeSource", () => {
  it.each([
    ["src/lib/stripe/get-stripe-client.ts", true],
    ["src/app/dashboard/connections/page.tsx", true],
    ["src/lib/stripe/stripe-client.fake.ts", false],
    ["src/lib/policy-gates/effects.fake.test.ts", false],
    ["src/lib/stripe/webhook-api.test.ts", false],
    ["src/lib/stripe/testing/stripe-webhook-fixtures.ts", false],
    ["src/app/dashboard/policy-gates/testing/gate-world.ts", false],
    ["src/types/css.d.ts", false],
    ["src/app/globals.css", false],
  ])("%s -> %s", (file, expected) => {
    expect(isRuntimeSource(file)).toBe(expected);
  });
});

describe("findStandIns", () => {
  const file = path.join("src", "lib", "email", "get-resend-client.ts");
  const reasons = (sourceText: string) =>
    findStandIns(file, sourceText).map(({ reason }) => reason);

  it.each([
    'import { fakeResend as make } from "./resend-client.fake";',
    'import type { InMemoryStripeClient } from "@/lib/stripe/stripe-client.fake";',
    'export { createScriptedFetch } from "@/lib/integrations/testing/scripted-fetch";',
    'export * from "../integrations/testing";',
    'const fake = await import("./resend-client.fake");',
    'const fake = require("./resend-client.fake.ts");',
    'import fake = require("./resend-client.fake");',
  ])("flags %s", (sourceText) => {
    expect(reasons(sourceText)).toHaveLength(1);
  });

  it("flags an in-memory repository built, imported or passed on", () => {
    expect(
      reasons(
        [
          'import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";',
          "const tasks = createInMemoryTaskRepository();",
          "const make = repositories.createInMemoryClientRepository;",
        ].join("\n"),
      ),
    ).toEqual([
      "uses the in-memory factory createInMemoryTaskRepository",
      "uses the in-memory factory createInMemoryTaskRepository",
      "uses the in-memory factory createInMemoryClientRepository",
    ]);
  });

  it("reports the line of each finding", () => {
    expect(
      findStandIns(file, '\n\nimport { x } from "./resend-client.fake";'),
    ).toEqual([{ line: 3, reason: 'imports the test double "./resend-client.fake"' }]);
  });

  it("accepts the definition of an in-memory repository beside its port", () => {
    expect(
      reasons(
        [
          "export const createInMemoryTaskRepository = (): TaskRepository => ({} as TaskRepository);",
          "export function createInMemoryClientRepository() { return {}; }",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("ignores packages, look-alike names, comments and strings", () => {
    expect(
      reasons(
        [
          'import { render } from "@testing-library/react";',
          'import { fakeNews } from "./fake-news";',
          'import { notFake } from "./resend-client.fakery";',
          "// createInMemoryTaskRepository() and ./resend-client.fake belong in tests",
          'const hint = "createInMemoryTaskRepository";',
        ].join("\n"),
      ),
    ).toEqual([]);
  });
});
