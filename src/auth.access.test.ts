import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encode } from "next-auth/jwt";
import { seedUsers } from "@/lib/auth/seed-users";
import { getSessionContext } from "@/lib/auth/session-context";
import { seedPasswords } from "@/lib/demo/demo-credentials";
import { toAuthSession } from "@/lib/auth/to-auth-session";

/**
 * Sign-in through /api/auth/*, as the Auth.js core runs it with the
 * configuration from src/auth.ts.
 *
 * The Next.js adapter ("next-auth") imports "next/server" without a file
 * extension, which Node's module loader refuses under vitest, so the adapter
 * itself cannot be loaded here. The stand-in below hands the configuration to
 * the Auth.js core the way the adapter does (setEnvDefaults in
 * node_modules/next-auth/lib/env.js). Providers, callbacks, cookies and CSRF
 * checks are the real ones. No request leaves the process: GitHub is a
 * scripted fetch, and vitest.setup.ts refuses every other host.
 */
const adapter = vi.hoisted(() => ({ options: [] as string[] }));

vi.mock("next-auth", async () => {
  const { Auth, setEnvDefaults } = await import("@auth/core");
  type AuthConfig = Parameters<typeof Auth>[1];
  return {
    default: (config: AuthConfig) => {
      adapter.options = Object.keys(config).sort();
      config.secret ??= process.env.AUTH_SECRET;
      config.basePath ||= "/api/auth";
      setEnvDefaults(process.env, config, true);
      const handler = (request: Request) => Auth(request, config);
      return { handlers: { GET: handler, POST: handler }, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() };
    },
  };
});

const SECRET = "test-only-secret-not-used-in-any-deployment";
const HOSTED_ORIGIN = "https://agencyos.example.com";
const LOCAL_ORIGIN = "http://localhost:3000";
const HOSTED_SESSION_COOKIE = "__Secure-authjs.session-token";
const LOCAL_SESSION_COOKIE = "authjs.session-token";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_USER_URL = "https://api.github.com/user";
const DAY = 24 * 60 * 60;

// The sign-in time src/auth.ts writes into the token, in seconds.
const nowInSeconds = () => Math.floor(Date.now() / 1000);

type Environment = Record<string, string | undefined>;

// A production build with the demo flag left on by mistake.
const hosted: Environment = {
  NODE_ENV: "production",
  AGENCYOS_ENABLE_DEMO_AUTH: "true",
  AUTH_SECRET: SECRET,
  AUTH_URL: HOSTED_ORIGIN,
  AUTH_GITHUB_ID: "test-github-client-id",
  AUTH_GITHUB_SECRET: "test-github-client-secret",
  AGENCYOS_GITHUB_ADMIN_IDS: "42",
  AGENCYOS_GITHUB_OPERATOR_IDS: "43",
  AUTH_TRUST_HOST: undefined,
  AUTH_REDIRECT_PROXY_URL: undefined,
  AUTH_SECRET_1: undefined,
  AUTH_SECRET_2: undefined,
  AUTH_SECRET_3: undefined,
  NEXTAUTH_SECRET: undefined,
  NEXTAUTH_URL: undefined,
};

const localDemo: Environment = { ...hosted, NODE_ENV: "development", AUTH_URL: LOCAL_ORIGIN };

type Handler = (request: Request) => Promise<Response>;

// src/auth.ts decides which providers exist when it is first loaded.
const loadAuth = async (environment: Environment): Promise<Handler> => {
  vi.resetModules();
  for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
  const route = await import("@/app/api/auth/[...nextauth]/route");
  return (request) => (request.method === "POST" ? route.POST : route.GET)(request as never);
};

const cookiePairs = (response: Response) =>
  response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]!);

const sessionCookieOf = (response: Response) =>
  response.headers.getSetCookie().find((cookie) => cookie.includes("authjs.session-token="));

const get = (handle: Handler, url: string, cookies: string[] = []) =>
  handle(new Request(url, { headers: { cookie: cookies.join("; ") } }));

const postForm = (handle: Handler, url: string, fields: Record<string, string>, cookies: string[] = []) =>
  handle(new Request(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookies.join("; ") },
    body: new URLSearchParams(fields),
  }));

const csrf = async (handle: Handler, origin: string) => {
  const response = await get(handle, `${origin}/api/auth/csrf`);
  const { csrfToken } = (await response.json()) as { csrfToken: string };
  return { csrfToken, response, cookies: cookiePairs(response) };
};

const submitSeedPassword = async (handle: Handler, origin: string, email: string, password: string) => {
  const { csrfToken, cookies } = await csrf(handle, origin);
  return postForm(handle, `${origin}/api/auth/callback/credentials`, { csrfToken, email, password }, cookies);
};

// What route handlers and Server Actions see after `toAuthSession(await auth())`.
const identity = async (handle: Handler, origin: string, cookies: string[]) => {
  const response = await get(handle, `${origin}/api/auth/session`, cookies);
  return getSessionContext(toAuthSession(await response.json()));
};

// A session cookie as Auth.js would issue it on HTTPS; the cookie name is the encryption salt.
const mint = async (token: Record<string, unknown>) =>
  `${HOSTED_SESSION_COOKIE}=${await encode({ token, secret: SECRET, salt: HOSTED_SESSION_COOKIE })}`;

type GitHubProfile = { id: number; login: string; email: string };

const scriptGitHub = (profile: GitHubProfile) => {
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    requests.push(url);
    if (url === GITHUB_TOKEN_URL) {
      return Response.json({ access_token: "test-token", token_type: "bearer", scope: "read:user,user:email" });
    }
    if (url === GITHUB_USER_URL) {
      return Response.json({ ...profile, name: "Synthetic Person", avatar_url: "https://example.com/avatar.png" });
    }
    throw new Error(`Unscripted request: ${url}`);
  });
  return requests;
};

const signInWithGitHub = async (handle: Handler) => {
  const { csrfToken, cookies } = await csrf(handle, HOSTED_ORIGIN);
  const start = await postForm(
    handle, `${HOSTED_ORIGIN}/api/auth/signin/github`, { csrfToken, callbackUrl: "/dashboard" }, cookies);
  expect(start.headers.get("location")).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize\?/);
  // The browser keeps one cookie per name; sign-in replaces the callback URL cookie.
  const jar = new Map([...cookies, ...cookiePairs(start)].map((pair) => [pair.split("=")[0]!, pair]));
  return get(handle, `${HOSTED_ORIGIN}/api/auth/callback/github?code=test-code`, [...jar.values()]);
};

beforeEach(() => {
  // Auth.js logs every refusal. The assertions below are the record.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a production build with AGENCYOS_ENABLE_DEMO_AUTH=true", () => {
  it("offers GitHub as the only way to sign in", async () => {
    const handle = await loadAuth(hosted);

    const providers = await get(handle, `${HOSTED_ORIGIN}/api/auth/providers`);

    expect(Object.keys(await providers.json())).toEqual(["github"]);
  });

  it.each(seedUsers.map((user) => [user.email, seedPasswords[user.id]]))(
    "does not accept the seed password of %s",
    async (email, password) => {
      const handle = await loadAuth(hosted);

      const response = await submitSeedPassword(handle, HOSTED_ORIGIN, email, password);

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(`${HOSTED_ORIGIN}/signin?error=Configuration`);
      expect(sessionCookieOf(response)).toBeUndefined();
    },
  );

  it("does not accept a session that local demo sign-in issued, under either cookie name", async () => {
    const local = await loadAuth(localDemo);
    const admin = seedUsers[0]!;
    const signedIn = await submitSeedPassword(local, LOCAL_ORIGIN, admin.email, seedPasswords[admin.id]);
    const localCookie = sessionCookieOf(signedIn)!.split(";")[0]!;
    // The password works locally, so the refusals in this block are not vacuous.
    expect(await identity(local, LOCAL_ORIGIN, [localCookie])).toEqual({
      userId: admin.id, role: admin.role, tenantId: admin.tenantId,
    });
    vi.unstubAllEnvs();

    const handle = await loadAuth(hosted);
    const value = localCookie.slice(`${LOCAL_SESSION_COOKIE}=`.length);

    expect(await identity(handle, HOSTED_ORIGIN, [localCookie])).toBeNull();
    expect(await identity(handle, HOSTED_ORIGIN, [`${HOSTED_SESSION_COOKIE}=${value}`])).toBeNull();
  });

  it.each(seedUsers.map((user) => [user.id, user.role, user.tenantId]))(
    "gives no identity to a correctly encrypted demo session for %s",
    async (id, role, tenantId) => {
      const handle = await loadAuth(hosted);
      // The worst case: AUTH_SECRET was reused between a laptop and the deployment.
      const cookie = await mint({ authSource: "demo", id, role, tenantId, sub: id, signedInAt: nowInSeconds() });

      // Read before any role check: `identity` drops a Client whatever the session says.
      const response = await get(handle, `${HOSTED_ORIGIN}/api/auth/session`, [cookie]);
      expect(toAuthSession(await response.json())).toBeNull();
    },
  );
});

describe("GitHub sign-in", () => {
  it("issues no session to a GitHub account that is not on the allowlist", async () => {
    const handle = await loadAuth(hosted);
    const requests = scriptGitHub({ id: 99, login: "synthetic-outsider", email: "outsider@example.com" });

    const response = await signInWithGitHub(handle);

    expect(requests).toEqual([GITHUB_TOKEN_URL, GITHUB_USER_URL]);
    expect(response.headers.get("location")).toBe(`${HOSTED_ORIGIN}/signin?error=AccessDenied`);
    expect(sessionCookieOf(response)).toBeUndefined();
  });

  it("matches the numeric account ID, not a login or email that looks like one", async () => {
    const handle = await loadAuth(hosted);
    scriptGitHub({ id: 99, login: "42", email: "42@example.com" });

    const response = await signInWithGitHub(handle);

    expect(sessionCookieOf(response)).toBeUndefined();
  });

  it.each([
    [42, "admin"],
    [43, "agent-operator"],
  ] as const)("signs in allowlisted account %i as %s in the one tenant", async (id, role) => {
    const handle = await loadAuth(hosted);
    scriptGitHub({ id, login: "synthetic-operator", email: "operator@example.com" });

    const response = await signInWithGitHub(handle);

    const cookie = sessionCookieOf(response)!;
    expect(response.headers.get("location")).toBe(`${HOSTED_ORIGIN}/dashboard`);
    expect(cookie.startsWith(`${HOSTED_SESSION_COOKIE}=`)).toBe(true);
    expect(cookie).toMatch(/; Path=\/; .*HttpOnly; Secure; SameSite=Lax$/);
    expect(await identity(handle, HOSTED_ORIGIN, [cookie.split(";")[0]!])).toEqual({
      userId: `github:${id}`, role, tenantId: "tenant-default",
    });
  });

  it("does not start without the CSRF token, and asks GitHub nothing without the PKCE cookie", async () => {
    const handle = await loadAuth(hosted);
    const requests = scriptGitHub({ id: 42, login: "synthetic-operator", email: "operator@example.com" });

    const start = await postForm(handle, `${HOSTED_ORIGIN}/api/auth/signin/github`, { callbackUrl: "/dashboard" });
    const callback = await get(handle, `${HOSTED_ORIGIN}/api/auth/callback/github?code=test-code`);

    expect(start.headers.get("location")).toBe(`${HOSTED_ORIGIN}/signin?error=MissingCSRF`);
    expect(callback.headers.get("location")).toBe(`${HOSTED_ORIGIN}/signin?error=Configuration`);
    expect(sessionCookieOf(callback)).toBeUndefined();
    expect(requests).toEqual([]);
  });
});

describe("an existing GitHub session", () => {
  const session = (id: string, extra: Record<string, unknown> = {}) =>
    mint({ authSource: "github", id, sub: id, signedInAt: nowInSeconds(), ...extra });

  it("is checked against the allowlist on every read, so removal ends it", async () => {
    const handle = await loadAuth(hosted);
    const cookie = await session("github:42");
    expect(await identity(handle, HOSTED_ORIGIN, [cookie])).toMatchObject({ userId: "github:42", role: "admin" });

    vi.stubEnv("AGENCYOS_GITHUB_ADMIN_IDS", "");

    expect(await identity(handle, HOSTED_ORIGIN, [cookie])).toBeNull();
  });

  it("is no identity for an account that is not on the allowlist, whatever the token claims", async () => {
    const handle = await loadAuth(hosted);
    const cookie = await session("github:99", { role: "admin", tenantId: "tenant-default" });

    expect(await identity(handle, HOSTED_ORIGIN, [cookie])).toBeNull();
  });

  it("takes its role and tenant from the allowlist, never from the token", async () => {
    const handle = await loadAuth(hosted);
    const cookie = await session("github:43", { role: "admin", tenantId: "tenant-other" });

    expect(await identity(handle, HOSTED_ORIGIN, [cookie])).toEqual({
      userId: "github:43", role: "agent-operator", tenantId: "tenant-default",
    });
  });

  it("cannot be rewritten through the session update endpoint", async () => {
    const handle = await loadAuth(hosted);
    const outsider = await session("github:99");
    const { csrfToken, cookies } = await csrf(handle, HOSTED_ORIGIN);

    const update = await handle(new Request(`${HOSTED_ORIGIN}/api/auth/session`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: [...cookies, outsider].join("; ") },
      body: JSON.stringify({ csrfToken, data: { id: "github:42", role: "admin", authSource: "github" } }),
    }));

    const rewritten = sessionCookieOf(update)!.split(";")[0]!;
    expect(update.status).toBe(200);
    expect(await identity(handle, HOSTED_ORIGIN, [rewritten])).toBeNull();
  });

  it("is ended by sign-out only with the CSRF token", async () => {
    const handle = await loadAuth(hosted);
    const cookie = await session("github:42");
    const { csrfToken, cookies } = await csrf(handle, HOSTED_ORIGIN);

    const forged = await postForm(handle, `${HOSTED_ORIGIN}/api/auth/signout`, {}, [cookie]);
    const signedOut = await postForm(handle, `${HOSTED_ORIGIN}/api/auth/signout`, { csrfToken }, [...cookies, cookie]);

    expect(forged.headers.get("location")).toBe(`${HOSTED_ORIGIN}/signin?error=MissingCSRF`);
    expect(sessionCookieOf(forged)).toBeUndefined();
    expect(sessionCookieOf(signedOut)).toMatch(new RegExp(`^${HOSTED_SESSION_COOKIE}=; .*Max-Age=0`));
  });

  it("ends 7 days after sign-in, however often /api/auth/session issues its cookie again", async () => {
    const signInTime = new Date("2026-12-19T09:00:00.000Z").getTime();
    vi.useFakeTimers({ toFake: ["Date"], now: signInTime });
    const handle = await loadAuth(hosted);
    scriptGitHub({ id: 42, login: "synthetic-operator", email: "operator@example.com" });
    const signedIn = sessionCookieOf(await signInWithGitHub(handle))!.split(";")[0]!;
    // A plain read, and an update that asks for a new sign-in time.
    const reissue = async (cookie: string) => {
      const { csrfToken, cookies } = await csrf(handle, HOSTED_ORIGIN);
      return [
        await get(handle, `${HOSTED_ORIGIN}/api/auth/session`, [cookie]),
        await handle(new Request(`${HOSTED_ORIGIN}/api/auth/session`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie: [...cookies, cookie].join("; ") },
          body: JSON.stringify({ csrfToken, data: { signedInAt: nowInSeconds() } }),
        })),
      ];
    };

    vi.setSystemTime(signInTime + (7 * DAY - 1) * 1000);
    const renewed = (await reissue(signedIn)).map((response) => sessionCookieOf(response)!.split(";")[0]!);
    for (const cookie of renewed) {
      expect(await identity(handle, HOSTED_ORIGIN, [cookie])).toMatchObject({ userId: "github:42", role: "admin" });
    }

    vi.setSystemTime(signInTime + 7 * DAY * 1000);
    for (const cookie of renewed) {
      for (const refused of await reissue(cookie)) {
        expect(await refused.json()).toBeNull();
        expect(sessionCookieOf(refused)).toMatch(new RegExp(`^${HOSTED_SESSION_COOKIE}=; .*Max-Age=0`));
      }
    }
  });

  it("ends at once without a sign-in time, as every session issued before the limit has none", async () => {
    const handle = await loadAuth(hosted);
    const cookie = await session("github:42", { signedInAt: undefined });

    const response = await get(handle, `${HOSTED_ORIGIN}/api/auth/session`, [cookie]);

    expect(await response.json()).toBeNull();
    expect(sessionCookieOf(response)).toMatch(new RegExp(`^${HOSTED_SESSION_COOKIE}=; .*Max-Age=0`));
  });
});

describe("Auth.js defaults", () => {
  it("are left alone: src/auth.ts sets providers, pages and callbacks only", async () => {
    await loadAuth(hosted);

    expect(adapter.options).toEqual(["callbacks", "pages", "providers"]);
  });

  it("protect the CSRF cookie with the __Host- prefix on HTTPS", async () => {
    const handle = await loadAuth(hosted);

    const { response } = await csrf(handle, HOSTED_ORIGIN);

    expect(response.headers.getSetCookie()).toContainEqual(
      expect.stringMatching(/^__Host-authjs\.csrf-token=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Lax$/),
    );
  });
});
