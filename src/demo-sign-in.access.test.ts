import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encode } from "next-auth/jwt";
import { NextRequest } from "next/server";
import { seedUsers, type SeedUser } from "@/lib/auth/seed-users";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { seedPasswords } from "@/lib/demo/demo-credentials";
import { middleware } from "@/middleware";

/**
 * Every way found to get a seed account in without `next dev`: each value of
 * NODE_ENV and AGENCYOS_ENABLE_DEMO_AUTH, the seed passwords, and session
 * cookies shaped like a demo session and encrypted with the deployment's own
 * AUTH_SECRET. Each refusal has a matching control that succeeds in local
 * development, so no refusal below passes by accident.
 *
 * Sign-in runs through the Auth.js core with the configuration from
 * src/auth.ts, handed over the way the next-auth adapter does it
 * (node_modules/next-auth/lib/env.js); vitest cannot load the adapter itself.
 * No request leaves the process.
 */
vi.mock("next-auth", async () => {
  const { Auth, setEnvDefaults } = await import("@auth/core");
  type AuthConfig = Parameters<typeof Auth>[1];
  return {
    default: (config: AuthConfig) => {
      config.secret ??= process.env.AUTH_SECRET;
      config.basePath ||= "/api/auth";
      setEnvDefaults(process.env, config, true);
      const handler = (request: Request) => Auth(request, config);
      return { handlers: { GET: handler, POST: handler }, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() };
    },
  };
});

const SECRET = "test-only-secret-not-used-in-any-deployment";
const ORIGIN = "https://agencyos.example.com";
const SESSION_COOKIE = "__Secure-authjs.session-token";

type Environment = Record<string, string | undefined>;

const environment = (nodeEnv: string | undefined, demoFlag: string | undefined): Environment => ({
  NODE_ENV: nodeEnv,
  AGENCYOS_ENABLE_DEMO_AUTH: demoFlag,
  AUTH_SECRET: SECRET,
  AUTH_URL: ORIGIN,
  AUTH_GITHUB_ID: "test-github-client-id",
  AUTH_GITHUB_SECRET: "test-github-client-secret",
  // Seed IDs written into the allowlist by mistake must still grant nothing.
  AGENCYOS_GITHUB_ADMIN_IDS: "42,user-admin,user-operator",
  AGENCYOS_GITHUB_OPERATOR_IDS: "43,user-client",
  AUTH_TRUST_HOST: undefined,
  AUTH_REDIRECT_PROXY_URL: undefined,
  AUTH_SECRET_1: undefined,
  AUTH_SECRET_2: undefined,
  AUTH_SECRET_3: undefined,
  NEXTAUTH_SECRET: undefined,
  NEXTAUTH_URL: undefined,
});

type Handler = (request: Request) => Promise<Response>;

// src/auth.ts decides which providers exist when it is first loaded.
const loadAuth = async (values: Environment): Promise<Handler> => {
  vi.resetModules();
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
  const route = await import("@/app/api/auth/[...nextauth]/route");
  return (request) => (request.method === "POST" ? route.POST : route.GET)(request as never);
};

const cookiePairs = (response: Response) =>
  response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]!);

const hasSessionCookie = (response: Response) =>
  response.headers.getSetCookie().some((cookie) => /authjs\.session-token=[^;]/.test(cookie));

const providerIds = async (handle: Handler) =>
  Object.keys(await (await handle(new Request(`${ORIGIN}/api/auth/providers`))).json());

const submitPassword = async (handle: Handler, email: string, password: string) => {
  const csrf = await handle(new Request(`${ORIGIN}/api/auth/csrf`));
  const { csrfToken } = (await csrf.json()) as { csrfToken: string };
  return handle(new Request(`${ORIGIN}/api/auth/callback/credentials`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookiePairs(csrf).join("; ") },
    body: new URLSearchParams({ csrfToken, email, password }),
  }));
};

const submitSeedPassword = (handle: Handler, user: SeedUser) => submitPassword(handle, user.email, seedPasswords[user.id]);

// What route handlers and Server Actions receive from `toAuthSession(await auth())`,
// before any role check, so a Client identity counts as much as an operator's.
const sessionUser = async (handle: Handler, cookie: string) => {
  const response = await handle(new Request(`${ORIGIN}/api/auth/session`, { headers: { cookie } }));
  return toAuthSession(await response.json())?.user ?? null;
};

const mint = async (token: Record<string, unknown>) =>
  `${SESSION_COOKIE}=${await encode({ token, secret: SECRET, salt: SESSION_COOKIE })}`;

const passesPageGuard = async (path: string, cookie: string) =>
  (await middleware(new NextRequest(`${ORIGIN}${path}`, { headers: { cookie } })))
    .headers.get("x-middleware-next") === "1";

const areaOf = (user: SeedUser) => (user.role === "client" ? "/portal" : "/dashboard");

beforeEach(() => {
  // Auth.js logs every refusal. The assertions are the record.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const NODE_ENVS = ["production", "test", undefined, "", "Development", "development ", "dev"];
const DEMO_FLAGS = ["true", "TRUE", "True", "1", "yes", " true", "true ", "", undefined];
const combinations = [
  ...NODE_ENVS.flatMap((nodeEnv) => DEMO_FLAGS.map((flag) => [nodeEnv, flag] as const)),
  ...DEMO_FLAGS.filter((flag) => flag !== "true").map((flag) => ["development", flag] as const),
];

describe("password sign-in", () => {
  it.each(combinations)(
    "does not exist with NODE_ENV=%j and AGENCYOS_ENABLE_DEMO_AUTH=%j",
    async (nodeEnv, flag) => {
      const handle = await loadAuth(environment(nodeEnv, flag));

      expect(await providerIds(handle)).toEqual(["github"]);
      for (const user of seedUsers) {
        expect(hasSessionCookie(await submitSeedPassword(handle, user))).toBe(false);
      }
    },
  );

  it("exists only with NODE_ENV=development and AGENCYOS_ENABLE_DEMO_AUTH=true", async () => {
    const handle = await loadAuth(environment("development", "true"));

    expect(await providerIds(handle)).toEqual(["github", "credentials"]);
    for (const user of seedUsers) {
      expect(hasSessionCookie(await submitSeedPassword(handle, user))).toBe(true);
    }
  });

  it("signs a seed account in as itself, with its own password and no other", async () => {
    const handle = await loadAuth(environment("development", "true"));

    for (const user of seedUsers) {
      const signedIn = await submitSeedPassword(handle, user);
      const cookie = cookiePairs(signedIn).find((pair) => pair.startsWith(`${SESSION_COOKIE}=`))!;
      expect(await sessionUser(handle, cookie)).toEqual({ id: user.id, role: user.role, tenantId: user.tenantId });
      for (const other of seedUsers.filter((candidate) => candidate !== user)) {
        expect(hasSessionCookie(await submitPassword(handle, user.email, seedPasswords[other.id]))).toBe(false);
      }
      expect(hasSessionCookie(await submitPassword(handle, user.email, `${seedPasswords[user.id]}-wrong`))).toBe(false);
    }
  });
});

const tokenShapes = (user: SeedUser): [string, Record<string, unknown>][] => {
  const claims = { role: user.role, tenantId: user.tenantId, signedInAt: Math.floor(Date.now() / 1000) };
  return [
    ["as local demo sign-in issues it", { authSource: "demo", id: user.id, sub: user.id, email: user.email, name: user.name, ...claims }],
    ["with no auth source", { id: user.id, sub: user.id, ...claims }],
    ["with auth source credentials", { authSource: "credentials", id: user.id, sub: user.id, ...claims }],
    ["with auth source DEMO", { authSource: "DEMO", id: user.id, sub: user.id, ...claims }],
    ["claiming GitHub with the seed ID", { authSource: "github", id: user.id, sub: user.id, ...claims }],
    ["claiming GitHub with a github: seed ID", { authSource: "github", id: `github:${user.id}`, sub: `github:${user.id}`, ...claims }],
    ["with the seed ID as subject only", { sub: user.id, ...claims }],
  ];
};

const tokens = seedUsers.flatMap((user) =>
  tokenShapes(user).map(([shape, token]) => [user.id, shape, user, token] as const));

describe("a session cookie for a seed account, encrypted with the deployment's AUTH_SECRET", () => {
  it.each(tokens)(
    "for %s %s gives no identity on a production build with the demo flag on",
    async (_id, _shape, user, token) => {
      const handle = await loadAuth(environment("production", "true"));
      const cookie = await mint(token);

      expect(await sessionUser(handle, cookie)).toBeNull();
      expect(await passesPageGuard(areaOf(user), cookie)).toBe(false);
    },
  );

  it.each(seedUsers.map((user) => [user.id, user] as const))(
    "for %s as local demo sign-in issues it works in local development",
    async (_id, user) => {
      const handle = await loadAuth(environment("development", "true"));
      const cookie = await mint(tokenShapes(user)[0]![1]);

      expect(await sessionUser(handle, cookie)).toEqual({ id: user.id, role: user.role, tenantId: user.tenantId });
      expect(await passesPageGuard(areaOf(user), cookie)).toBe(true);
    },
  );
});
