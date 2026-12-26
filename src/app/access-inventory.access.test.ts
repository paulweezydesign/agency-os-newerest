import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config, middleware } from "@/middleware";
import { appNextConfig as nextConfig } from "../../next.config";

/**
 * Every HTTP route, Server Action and page, with who may use it and the test
 * that pins that rule. A new route.ts, "use server" file or page fails this
 * file until it is added here, which is the moment to decide its access rule
 * and write its test. docs/private-beta-auth.md shows the same list.
 */
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

type Access =
  /** Anyone, signed in or not. Reads and writes nothing that belongs to a tenant. */
  | "public"
  /** Anyone may send it; only a request signed with the provider's secret is applied. */
  | "signed by the provider"
  /** An admin or agent operator. Everything is read and written within the session's tenant. */
  | "operator"
  /** A Client user, for a Project of their own Client only. */
  | "Client who owns the Project"
  | "operator, or Client who owns the Project";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";
type RouteEntry = { methods: Partial<Record<Method, Access>>; test: string };

const SESSION_TABLE = "app/api/session-route-access.test.ts";
const REMAINING_TABLE = "app/api/remaining-route-access.access.test.ts";
const JOBS_TABLE = "app/api/jobs-route-access.access.test.ts";
const AGENT_MEMORY_TABLE = "app/api/agent-memory-route-access.access.test.ts";

const ROUTES: Record<string, RouteEntry> = {
  "app/api/agents/[name]/chat/route.ts": { methods: { POST: "operator" }, test: SESSION_TABLE },
  "app/api/agents/[name]/history/route.ts": { methods: { GET: "operator" }, test: AGENT_MEMORY_TABLE },
  "app/api/agents/[name]/memory/route.ts": { methods: { GET: "operator", PATCH: "operator" }, test: AGENT_MEMORY_TABLE },
  "app/api/auth/[...nextauth]/route.ts": { methods: { GET: "public", POST: "public" }, test: "auth.access.test.ts" },
  "app/api/clients/[clientId]/pipeline/route.ts": { methods: { POST: "operator" }, test: SESSION_TABLE },
  "app/api/clients/[clientId]/projects/route.ts": { methods: { GET: "operator", POST: "operator" }, test: SESSION_TABLE },
  "app/api/clients/[clientId]/route.ts": { methods: { GET: "operator" }, test: SESSION_TABLE },
  "app/api/clients/[clientId]/workflow/route.ts": { methods: { GET: "operator", POST: "operator" }, test: REMAINING_TABLE },
  "app/api/clients/route.ts": { methods: { GET: "operator", POST: "operator" }, test: SESSION_TABLE },
  "app/api/health/route.ts": { methods: { GET: "public" }, test: "app/api/health/route.test.ts" },
  "app/api/integrations/[integrationId]/check/route.ts": { methods: { POST: "operator" }, test: "app/api/integrations/[integrationId]/check/route.test.ts" },
  "app/api/jobs/[jobId]/decision/route.ts": { methods: { POST: "operator" }, test: JOBS_TABLE },
  "app/api/jobs/[jobId]/route.ts": { methods: { GET: "operator" }, test: JOBS_TABLE },
  "app/api/monday-sync-logs/route.ts": { methods: { GET: "operator" }, test: SESSION_TABLE },
  "app/api/operator-pilot/[id]/route.ts": { methods: { GET: "operator", PATCH: "operator" }, test: REMAINING_TABLE },
  "app/api/operator-pilot/route.ts": { methods: { GET: "operator", POST: "operator" }, test: REMAINING_TABLE },
  "app/api/policy-gates/[gateId]/decision/route.ts": { methods: { POST: "operator" }, test: SESSION_TABLE },
  "app/api/policy-gates/route.ts": { methods: { GET: "operator", POST: "operator" }, test: SESSION_TABLE },
  "app/api/projects/[projectId]/agent-runs/route.ts": { methods: { GET: "operator", POST: "operator" }, test: REMAINING_TABLE },
  "app/api/projects/[projectId]/artifacts/route.ts": { methods: { GET: "operator", POST: "operator" }, test: SESSION_TABLE },
  "app/api/projects/[projectId]/artifacts/send-sow/route.ts": { methods: { POST: "operator" }, test: SESSION_TABLE },
  "app/api/projects/[projectId]/budget-alerts/route.ts": { methods: { GET: "operator" }, test: SESSION_TABLE },
  "app/api/projects/[projectId]/change-requests/[changeRequestId]/decision/route.ts": { methods: { POST: "operator, or Client who owns the Project" }, test: SESSION_TABLE },
  "app/api/projects/[projectId]/change-requests/route.ts": { methods: { POST: "operator, or Client who owns the Project" }, test: SESSION_TABLE },
  "app/api/projects/[projectId]/deposits/route.ts": { methods: { POST: "operator" }, test: SESSION_TABLE },
  "app/api/projects/[projectId]/design-reviews/[reviewId]/decision/route.ts": { methods: { POST: "Client who owns the Project" }, test: SESSION_TABLE },
  "app/api/projects/[projectId]/design-reviews/route.ts": { methods: { GET: "operator, or Client who owns the Project", POST: "operator" }, test: SESSION_TABLE },
  "app/api/projects/[projectId]/github/route.ts": { methods: { POST: "operator" }, test: SESSION_TABLE },
  "app/api/projects/[projectId]/jobs/route.ts": { methods: { GET: "operator", POST: "operator" }, test: JOBS_TABLE },
  "app/api/projects/[projectId]/route.ts": { methods: { GET: "operator" }, test: SESSION_TABLE },
  "app/api/projects/[projectId]/spend/route.ts": { methods: { POST: "operator" }, test: SESSION_TABLE },
  "app/api/projects/[projectId]/tasks/route.ts": { methods: { GET: "operator", POST: "operator" }, test: SESSION_TABLE },
  "app/api/projects/[projectId]/uat/route.ts": { methods: { GET: "operator, or Client who owns the Project", POST: "operator" }, test: SESSION_TABLE },
  "app/api/projects/[projectId]/uat/sign-off/route.ts": { methods: { POST: "Client who owns the Project" }, test: SESSION_TABLE },
  "app/api/rag/ingest/route.ts": { methods: { POST: "operator" }, test: REMAINING_TABLE },
  "app/api/evals/pm/route.ts": { methods: { GET: "operator", POST: "operator" }, test: REMAINING_TABLE },
  "app/api/rag/query/route.ts": { methods: { POST: "operator" }, test: REMAINING_TABLE },
  "app/api/sync-logs/route.ts": { methods: { GET: "operator" }, test: SESSION_TABLE },
  "app/api/tasks/[taskId]/route.ts": { methods: { PATCH: "operator" }, test: SESSION_TABLE },
  "app/api/webhooks/linear/route.ts": { methods: { POST: "signed by the provider" }, test: "app/api/webhooks/linear/route.test.ts" },
  "app/api/webhooks/monday/route.ts": { methods: { POST: "signed by the provider" }, test: "app/api/webhooks/monday/route.test.ts" },
  "app/api/webhooks/stripe/route.ts": { methods: { POST: "signed by the provider" }, test: "app/api/webhooks/stripe/route.test.ts" },
};

const ACTIONS_TEST = "app/dashboard/server-actions.access.test.ts";

/** Files that start with "use server": every exported function is a public POST endpoint. */
const ACTION_FILES: Record<string, { actions: Record<string, Access>; test: string }> = {
  "app/dashboard/clients/[clientId]/actions.ts": { actions: { createProjectAction: "operator" }, test: ACTIONS_TEST },
  "app/dashboard/clients/actions.ts": { actions: { createClientAction: "operator" }, test: ACTIONS_TEST },
  "app/dashboard/policy-gates/actions.ts": {
    actions: { requestClientEmailGateAction: "operator", decidePolicyGateAction: "operator" },
    test: ACTIONS_TEST,
  },
  "app/dashboard/projects/[projectId]/actions.ts": {
    actions: {
      createTaskAction: "operator",
      updateTaskStatusAction: "operator",
      recordProjectSpendAction: "operator",
      requestDepositAction: "operator",
      bindGithubRepoAction: "operator",
      createArtifactAction: "operator",
      generateStructuredBriefAction: "operator",
      updateStructuredBriefAction: "operator",
      sendSowAction: "operator",
    },
    test: ACTIONS_TEST,
  },
};

/**
 * Actions written inside a page. All three only call Auth.js: two sign the
 * caller out, and one submits the local demo sign-in form, which Auth.js
 * refuses outside local development (auth.access.test.ts).
 */
const INLINE_ACTIONS: Record<string, { count: number; access: Access; calls: string }> = {
  "app/(portal)/layout.tsx": { count: 1, access: "public", calls: "signOut(" },
  "app/dashboard/page.tsx": { count: 1, access: "public", calls: "signOut(" },
  "app/signin/page.tsx": { count: 1, access: "public", calls: 'signIn("credentials"' },
};

/** Pages outside /dashboard and /portal. The page guard does not run for them. */
const PUBLIC_PAGES = ["/", "/pay/cancelled", "/pay/thank-you", "/signin"];

const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs)$/;
const TEST_FILE = /\.test\.tsx?$/;
const posix = (file: string) => file.split(path.sep).join("/");

// withWorkflow (next.config.ts) writes the Vercel Workflow runtime routes under
// app/.well-known/workflow/ when the config loads. They are generated and gitignored,
// and they carry no app access: the webhook route only resumes hooks made with
// createWebhook, and the job kickoff uses createHook, resumed only from the operator
// decision route (src/app/api/jobs/[jobId]/decision/route.ts).
const GENERATED = /^app\/\.well-known\/workflow\//;

const allFiles = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .map(posix)
  .filter((file) => !GENERATED.test(file))
  .sort();
const sourceFiles = allFiles.filter((file) => SOURCE_FILE.test(file) && !TEST_FILE.test(file));
const read = (file: string) => readFileSync(path.join(SRC, file), "utf8");

const routeFiles = sourceFiles.filter((file) => /(^|\/)route\.(ts|tsx|js|jsx|mjs)$/.test(file));
// Next.js also serves these file names under app/ as endpoints, with no route.ts in sight.
const metadataRouteFiles = sourceFiles.filter((file) =>
  /^app\/(.*\/)?(sitemap|robots|manifest|opengraph-image|twitter-image|icon|apple-icon)\d*\.(ts|tsx|js|jsx|mjs)$/.test(file));
const pageFiles = sourceFiles.filter((file) => /(^|\/)page\.(tsx|jsx|ts|js)$/.test(file));

const METHODS = "GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS";
const exportedMethods = (source: string): string[] => {
  const found = new Set<string>();
  for (const match of source.matchAll(new RegExp(`export\\s+(?:const|let|var|async\\s+function|function)\\s+(${METHODS})\\b`, "g"))) {
    found.add(match[1]!);
  }
  // `export const { GET, POST } = handlers` and `export { GET, POST }`.
  for (const match of source.matchAll(/export\s+(?:const\s+)?\{([^}]*)\}/g)) {
    for (const name of match[1]!.split(",").map((part) => part.trim().split(/\s+as\s+/).pop()!)) {
      if (new RegExp(`^(${METHODS})$`).test(name)) found.add(name);
    }
  }
  return [...found].sort();
};

const USE_SERVER = /^\s*["']use server["'];?\s*$/gm;
const directiveCount = (source: string) => [...source.matchAll(USE_SERVER)].length;
const startsWithDirective = (source: string) => /^\s*["']use server["'];?\s*$/.test(source.split("\n", 1)[0]!);
const exportedFunctions = (source: string): string[] =>
  [...source.matchAll(/^export\s+(?:const|async\s+function|function)\s+(\w+)/gm)].map((match) => match[1]!).sort();

const importsOf = (testFile: string): string[] => {
  const specifiers = [...read(testFile).matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)].map((match) => match[1]!);
  return specifiers
    .filter((specifier) => specifier.startsWith(".") || specifier.startsWith("@/"))
    .map((specifier) => posix(specifier.startsWith("@/")
      ? specifier.slice(2)
      : path.join(path.dirname(testFile), specifier)));
};
const withoutExtension = (file: string) => file.replace(SOURCE_FILE, "");

const urlOf = (pageFile: string) => {
  const segments = pageFile.split("/").slice(1, -1).filter((segment) => !/^\(.*\)$/.test(segment));
  return `/${segments.map((segment) => (segment.startsWith("[") ? "example" : segment)).join("/")}`;
};

describe("HTTP routes", () => {
  it("are all listed here with an access rule", () => {
    expect(routeFiles).toEqual(Object.keys(ROUTES).sort());
  });

  it("include no metadata route: a sitemap, robots, manifest, icon or social image file would be a public endpoint nobody listed", () => {
    expect(metadataRouteFiles).toEqual([]);
  });

  it.each(Object.entries(ROUTES))("%s lists every method it exports", (file, entry) => {
    expect(exportedMethods(read(file))).toEqual(Object.keys(entry.methods).sort());
  });

  it.each(Object.entries(ROUTES))("%s is exercised by the test that pins its rule", (file, entry) => {
    expect(existsSync(path.join(SRC, entry.test))).toBe(true);
    expect(importsOf(entry.test)).toContain(withoutExtension(file));
  });
});

describe("Server Actions", () => {
  const withDirective = sourceFiles.filter((file) => directiveCount(read(file)) > 0);

  it("live only in the files listed here", () => {
    expect(withDirective).toEqual([...Object.keys(ACTION_FILES), ...Object.keys(INLINE_ACTIONS)].sort());
  });

  it.each(Object.entries(ACTION_FILES))("%s lists every action it exports", (file, entry) => {
    const source = read(file);

    expect(startsWithDirective(source)).toBe(true);
    expect(directiveCount(source)).toBe(1);
    expect(exportedFunctions(source)).toEqual(Object.keys(entry.actions).sort());
  });

  it.each(Object.entries(ACTION_FILES))("%s is exercised by the test that pins its rules", (file, entry) => {
    expect(existsSync(path.join(SRC, entry.test))).toBe(true);
    expect(importsOf(entry.test)).toContain(withoutExtension(file));
  });

  it.each(Object.entries(INLINE_ACTIONS))("%s holds only its Auth.js action", (file, entry) => {
    const source = read(file);

    expect(startsWithDirective(source)).toBe(false);
    expect(directiveCount(source)).toBe(entry.count);
    // The body after the directive is one Auth.js call: nothing else to guard.
    const afterDirective = source.split(/["']use server["'];?/)[1]!;
    expect(afterDirective.trimStart().replace(/^try\s*\{\s*/, "").startsWith(`await ${entry.calls}`)).toBe(true);
  });
});

describe("pages", () => {
  const urls = pageFiles.map(urlOf).sort();
  // The middleware runs for every page to set its Content-Security-Policy, so the page
  // guard shows in what it does with a signed-out visit: it sends it to sign-in.
  const sentToSignIn = async (url: string) => {
    const response = await middleware(new NextRequest(`https://agencyos.example.com${url}`));
    return response.headers.get("location")?.startsWith("https://agencyos.example.com/signin?") === true;
  };
  const guardedPages = async () => {
    const guarded = await Promise.all(urls.map(sentToSignIn));
    return urls.filter((_, index) => guarded[index]);
  };

  beforeEach(() => {
    vi.stubEnv("AUTH_SECRET", "test-only-secret-not-used-in-any-deployment");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("all run the middleware", () => {
    expect(urls.filter((url) => !unstable_doesMiddlewareMatch({ config, url }))).toEqual([]);
  });

  it("outside the dashboard and the portal are the four listed as public", async () => {
    const guarded = await guardedPages();

    expect(urls.filter((url) => !guarded.includes(url))).toEqual(PUBLIC_PAGES);
  });

  it("under /dashboard and /portal are all behind the page guard", async () => {
    const guarded = await guardedPages();

    expect(guarded.length).toBe(urls.length - PUBLIC_PAGES.length);
    expect(guarded.every((url) => url.startsWith("/dashboard") || url.startsWith("/portal"))).toBe(true);
  });
});

describe("build settings that access depends on", () => {
  // Bundled code sees NODE_ENV "production" in every `next build` unless this is set,
  // and local demo sign-in needs "development" (node_modules/next/dist/build/define-env.js).
  it("cannot make a hosted build a development build", () => {
    expect(nextConfig.experimental?.allowDevelopmentBuild).toBeUndefined();
  });

  // https://nextjs.org/docs/15/app/api-reference/config/next-config-js/serverActions#allowedorigins
  it("lets Server Actions be called from the app's own origin only", () => {
    expect(nextConfig.experimental?.serverActions).toBeUndefined();
  });
});
