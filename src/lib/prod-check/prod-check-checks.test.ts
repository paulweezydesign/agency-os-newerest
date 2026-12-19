import { describe, expect, it } from "vitest";
import { pageContentSecurityPolicy } from "@/lib/http/security-headers";
import { hasConnectionTest } from "@/lib/integrations/connection-checks";
import { INTEGRATION_IDS } from "@/lib/integrations/registry";
import {
  SERVICES, afterRestartChecks, refusedSessionChecks, signedInChecks, signedOutChecks,
} from "../../../scripts/prod-check/checks.mjs";
import { LISTED_ACCOUNT, unexpectedLogLines } from "../../../scripts/prod-check/config.mjs";

/**
 * The checks run here against a stand-in for the app. A sound stand-in passes
 * every check; each defect below must make exactly the checks named for it fail.
 * That is the proof that a PASS from the real run means something.
 */
const SECURITY_HEADERS = {
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};
const COOKIES = { listed: "session=listed", unlisted: "session=unlisted", demo: "session=demo", otherSecret: "session=other-secret" };
const CLIENT = "Production check 0a1b2c3d";
const ORIGIN = "http://localhost:3100";

type Defects = Partial<{
  healthStatus: number; healthCache: string; healthAllows: string; withoutHeader: string; poweredBy: boolean; passwordField: boolean;
  passwordProvider: boolean; seedPasswordWorks: boolean; openPage: string; openApi: string; openWrite: boolean; webhookAccepts: string;
  accepts: keyof typeof COOKIES; role: string; operatorPortal: boolean; brokenPage: string; forgetsClients: boolean; stalePage: boolean;
  connected: string; callsOut: string; lostAfterRestart: boolean; emptyChatReply: boolean; chatLeaksConfiguration: boolean;
  framePolicyOnly: boolean; scriptWithoutNonce: boolean; sameNonce: boolean; noScripts: boolean; loosePolicy: "eval" | "inline styles";
}>;

const fakeApp = (defects: Defects = {}) => {
  const clients: { id: string; name: string; contactEmail: string }[] = [];
  let demoSession = false;
  let signInVisits = 0;
  const reply = (status: number, body = "", headers: Record<string, string> | [string, string][] = {}) => {
    const all = new Headers(Object.entries(SECURITY_HEADERS));
    for (const [name, value] of Array.isArray(headers) ? headers : Object.entries(headers)) all.set(name, value);
    if (defects.withoutHeader) all.delete(defects.withoutHeader);
    if (defects.poweredBy) all.set("x-powered-by", "Next.js");
    return new Response([204, 304].includes(status) ? null : body, { status, headers: all });
  };
  const json = (status: number, value: unknown, headers = {}) => reply(status, JSON.stringify(value), { "content-type": "application/json", ...headers });
  const redirect = (to: string) => reply(307, "", { location: `${ORIGIN}${to}` });

  const get = async (target: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
    const method = init.method ?? "GET";
    const cookie = init.headers?.cookie ?? "";
    const operator = cookie === COOKIES.listed || (defects.accepts !== undefined && cookie === COOKIES[defects.accepts]) || (demoSession && cookie.includes("seed-session"));
    const route = `${method} ${target}`;

    if (target === "/api/health") {
      if (method !== "GET") return reply(defects.healthAllows === method ? 200 : 405);
      return json(defects.healthStatus ?? 200, { status: defects.healthStatus ? "unavailable" : "ok" }, { "cache-control": defects.healthCache ?? "no-store" });
    }
    if (route === "GET /signin") {
      const nonce = btoa(`sign-in visit ${defects.sameNonce ? 1 : ++signInVisits}`);
      const scripts = defects.noScripts ? "" : `<script nonce="${nonce}">theme</script><script src="/_next/static/chunks/main.js" async=""${defects.scriptWithoutNonce ? "" : ` nonce="${nonce}"`}></script>`;
      const sound = pageContentSecurityPolicy(nonce, false);
      const loose = {
        eval: sound.replace("'strict-dynamic'", "'strict-dynamic' 'unsafe-eval'"),
        "inline styles": sound.replace(`style-src 'self' 'nonce-${nonce}'`, "style-src 'self' 'unsafe-inline'"),
      };
      const policy: Record<string, string> = defects.framePolicyOnly ? {} : { "content-security-policy": defects.loosePolicy ? loose[defects.loosePolicy] : sound };
      return reply(200, `<html><head><link rel="stylesheet" href="/_next/static/css/app.css">${scripts}</head><h1>Sign in</h1>${defects.passwordField ? '<input type="password">' : ""}</html>`, policy);
    }
    if (target.startsWith("/_next/static/")) return reply(200, "body{}");
    if (route === "GET /api/auth/providers") return json(200, defects.passwordProvider ? { credentials: { id: "credentials" } } : {});
    if (route === "GET /api/auth/csrf") return json(200, { csrfToken: "csrf" }, [["set-cookie", "csrf=1; Path=/; HttpOnly"]]);
    if (route === "POST /api/auth/callback/credentials") {
      if (!defects.seedPasswordWorks) return redirect("/api/auth/error?error=Configuration");
      demoSession = true;
      return reply(302, "", [["location", `${ORIGIN}/dashboard`], ["set-cookie", "authjs.session-token=seed-session-0123456789abcdef; Path=/; HttpOnly"]]);
    }
    if (route === "GET /api/auth/session") {
      if (!operator) return reply(200, "null");
      return json(200, { user: { id: `github:${LISTED_ACCOUNT}`, role: defects.role ?? "admin", tenantId: "tenant-default" } });
    }
    if (target.startsWith("/api/webhooks/")) return reply(defects.webhookAccepts && target.endsWith(defects.webhookAccepts) ? 200 : 503);
    if (["/", "/pay/thank-you", "/pay/cancelled"].includes(target)) return reply(200, "<html></html>");

    if (target === "/portal") {
      if (!operator) return redirect("/signin?callbackUrl=%2Fportal");
      return defects.operatorPortal ? reply(200, "<html>Portal</html>") : redirect("/dashboard");
    }
    if (target.startsWith("/dashboard")) {
      if (!operator && defects.openPage !== target) return redirect(`/signin?callbackUrl=${encodeURIComponent(target)}`);
      if (defects.brokenPage === target) return reply(500, "Internal Server Error");
      if (target === "/dashboard/clients") return reply(200, `<html>${defects.stalePage ? "" : clients.map(client => client.name).join(" ")}</html>`);
      const own = clients.find(client => target === `/dashboard/clients/${client.id}`);
      if (own) return reply(200, `<html>${own.name}</html>`);
      if (target === "/dashboard/connections") {
        return reply(200, `<html>${SERVICES.map((service: string) => `<span>${defects.connected === service ? "Connected" : "Not connected"}</span>`).join("")}</html>`);
      }
      return reply(200, "<html>Dashboard</html>");
    }
    if (target.startsWith("/api/integrations/")) {
      if (!operator) return json(401, { error: "Unauthorized" });
      const service = target.split("/")[3];
      return defects.callsOut === service
        ? json(200, { status: "connected", account: "someone" })
        : json(503, { error: `${service} is not connected. Set ITS_KEY in the server environment.` });
    }
    if (target === "/api/rag/query" || /^\/api\/agents\/[^/]+\/chat$/.test(target)) {
      if (!operator) return defects.chatLeaksConfiguration ? json(503, { error: "AI model (OpenAI) is not connected." }) : json(401, { error: "Unauthorized" });
      if (defects.emptyChatReply && target.includes("/chat")) return reply(200, "");
      return json(503, { error: "AI model (OpenAI) is not connected. Set OPENAI_API_KEY in the server environment." });
    }
    if (target === "/api/clients") {
      if (method === "POST") {
        if (!operator && !defects.openWrite) return json(401, { error: "Unauthorized" });
        const created = { id: `client-${clients.length + 1}`, ...JSON.parse(String(init.body)) };
        if (!defects.forgetsClients) clients.push(created);
        return json(201, created);
      }
      if (!operator && defects.openApi !== target) return json(401, { error: "Unauthorized" });
      return json(200, clients);
    }
    if (target.startsWith("/api/")) return !operator && defects.openApi !== target ? json(401, { error: "Unauthorized" }) : json(200, []);
    return reply(404, "Not found");
  };
  return { get, restart: () => { if (defects.lostAfterRestart) clients.length = 0; } };
};

/** Runs every part of the check against the stand-in and returns the names of the checks that failed. */
const failuresOf = async (defects: Defects = {}) => {
  const results: { name: string; passed: boolean }[] = [];
  const check = (name: string, passed: unknown) => { results.push({ name, passed: Boolean(passed) }); };
  const app = fakeApp(defects);
  const seedAdmin = { email: "admin@agencyos.local", password: "not-a-real-password" };
  await signedOutChecks({ get: app.get, check, url: ORIGIN, seedAdmin });
  await refusedSessionChecks({ get: app.get, check, cookies: COOKIES });
  await signedInChecks({ get: app.get, check, cookie: COOKIES.listed, clientName: CLIENT });
  app.restart();
  await afterRestartChecks({ get: app.get, check, cookie: COOKIES.listed, clientName: CLIENT });
  return { failed: results.filter(result => !result.passed).map(result => result.name), total: results.length };
};

describe("prod-check checks against a stand-in for the app", () => {
  it("pass, all of them, when the app is sound", async () => {
    const { failed, total } = await failuresOf();
    expect(failed).toEqual([]);
    expect(total).toBeGreaterThanOrEqual(50);
  });

  const defects: [string, Defects, string[]][] = [
    ["the health check reports the database down", { healthStatus: 503 },
      ['GET /api/health answers 200 {"status":"ok"}', "after a restart, the health check answers 200"]],
    ["the health check may be cached", { healthCache: "public, max-age=60" }, ["GET /api/health is not cached"]],
    ["the health check accepts DELETE", { healthAllows: "DELETE" }, ["DELETE /api/health is refused"]],
    ["a security header is missing", { withoutHeader: "x-frame-options" }, [
      "the five security headers arrive on /signin", "the five security headers arrive on /api/health",
      "the five security headers arrive on /_next/static/css/app.css"]],
    ["the Content-Security-Policy is missing", { withoutHeader: "content-security-policy" }, [
      "the five security headers arrive on /signin", "the five security headers arrive on /api/health",
      "the five security headers arrive on /_next/static/css/app.css", "every script on the sign-in page carries the nonce of its policy",
      "the sign-in page gets a new nonce on every request"]],
    ["the sign-in page has only the frame policy, as before pages had their own", { framePolicyOnly: true }, [
      "the five security headers arrive on /signin", "every script on the sign-in page carries the nonce of its policy",
      "the sign-in page gets a new nonce on every request"]],
    // Each half of what the development policy adds, alone on a production build.
    ["the sign-in page allows eval", { loosePolicy: "eval" }, [
      "the five security headers arrive on /signin", "every script on the sign-in page carries the nonce of its policy",
      "the sign-in page gets a new nonce on every request"]],
    ["the sign-in page allows inline styles", { loosePolicy: "inline styles" }, [
      "the five security headers arrive on /signin", "every script on the sign-in page carries the nonce of its policy",
      "the sign-in page gets a new nonce on every request"]],
    ["a script on the sign-in page lacks the nonce", { scriptWithoutNonce: true }, ["every script on the sign-in page carries the nonce of its policy"]],
    ["the sign-in page has no script to check", { noScripts: true }, ["every script on the sign-in page carries the nonce of its policy"]],
    ["the sign-in page gets the same nonce every time", { sameNonce: true }, ["the sign-in page gets a new nonce on every request"]],
    ["the framework announces itself", { poweredBy: true }, ["no X-Powered-By header is sent"]],
    ["the sign-in page has a password field", { passwordField: true }, ["the sign-in page shows no local demo form"]],
    ["Auth.js offers a password provider", { passwordProvider: true }, ["Auth.js lists no password provider"]],
    ["a seed password signs in", { seedPasswordWorks: true }, ["a seed password gets no session", "no session exists afterwards"]],
    ["a dashboard page opens signed out", { openPage: "/dashboard/clients" }, ["signed out, /dashboard/clients redirects to sign-in"]],
    ["an operator API answers signed out", { openApi: "/api/policy-gates" }, ["signed out, GET /api/policy-gates answers 401"]],
    ["the Clients API accepts a signed-out write", { openWrite: true }, ["signed out, POST /api/clients answers 401"]],
    ["a webhook accepts an unsigned event", { webhookAccepts: "linear" }, ["an unsigned linear webhook is refused while its secret is unset"]],
    ["an account that is not on the allowlist gets in", { accepts: "unlisted" },
      ["a GitHub account that is not on the allowlist is sent to sign-in and gets 401 from the API"]],
    ["a local demo session gets in", { accepts: "demo" }, ["a local demo session of the seed admin is sent to sign-in and gets 401 from the API"]],
    ["a session encrypted with another secret gets in", { accepts: "otherSecret" },
      ["a session encrypted with another secret is sent to sign-in and gets 401 from the API"]],
    ["the allowlisted account is not an admin", { role: "client" }, ["an allowlisted GitHub account is an admin in the one tenant"]],
    ["an operator can open the client portal", { operatorPortal: true }, ["an operator is sent from the client portal back to the dashboard"]],
    ["a dashboard page fails to render", { brokenPage: "/dashboard/policy-gates" }, ["signed in, /dashboard/policy-gates renders"]],
    ["a created Client is not stored", { forgetsClients: true }, [
      "GET /api/clients returns it with its contact email", "the Clients page shows it, so the page is rendered per request",
      "the Client's own page renders", "after a restart, the Client is still there with its contact email"]],
    ["the Clients page was built once at build time", { stalePage: true }, ["the Clients page shows it, so the page is rendered per request"]],
    ["a service shows as connected", { connected: "stripe" }, ["the connections page shows every service as not connected"]],
    ["a connection test reaches the service", { callsOut: "resend" }, ["resend: the connection test refuses and names what is missing"]],
    ["the data is gone after a restart", { lostAfterRestart: true }, ["after a restart, the Client is still there with its contact email"]],
    ["chat answers an empty reply instead of the refusal", { emptyChatReply: true }, [
      "POST /api/agents/project-manager/chat refuses at once while the AI model is not connected",
      "POST /api/agents/research/chat refuses at once while the AI model is not connected"]],
    ["a signed-out caller is told about configuration", { chatLeaksConfiguration: true }, [
      "signed out, POST /api/agents/project-manager/chat answers 401", "signed out, POST /api/rag/query answers 401"]],
  ];
  it.each(defects)("fail where they should when %s", async (_label, defect, expected) => {
    expect((await failuresOf(defect)).failed).toEqual(expected);
  });

  it("tests every service that has a connection test", () => {
    expect([...SERVICES].sort()).toEqual(INTEGRATION_IDS.filter(hasConnectionTest).sort());
  });
});

describe("prod-check server log", () => {
  const provoked = [
    "   \u001b[1m\u001b[38;2;173;127;168m▲ Next.js 15.5.29\u001b[22m\u001b[39m",
    " ✓ Ready in 831ms",
    '\u001b[31m[auth][error]\u001b[0m Error: Provider with id "credentials" not found. Available providers: [].',
    "    at url (/tmp/agency-prod-check-x/.next/server/chunks/7430.js:1:68804)",
    "    at async rB.handleResponse (/repo/node_modules/next/dist/compiled/next-server/app-route.runtime.prod.js:1:116929)",
    "\u001b[31m[auth][error]\u001b[0m JWTSessionError: Read more at https://errors.authjs.dev#jwtsessionerror",
    "\u001b[31m[auth][cause]\u001b[0m: Error: no matching decryption secret",
    "    at b1.clockTolerance (/tmp/agency-prod-check-x/.next/server/chunks/7430.js:1:62169)",
    "\u001b[31m[auth][details]\u001b[0m: {}",
  ];

  it("lets through only the two errors the check provokes itself", () => {
    expect(unexpectedLogLines(provoked.join("\n"))).toEqual([]);
  });
  it("reports any other error or warning line", () => {
    const others = [
      "[health] database check failed: MongooseServerSelectionError",
      " ⨯ TypeError: Cannot read properties of undefined (reading 'id')",
      "[auth][error] MissingSecret: Please define a `secret`.",
      "[auth][warn][env-url-basepath-mismatch]",
      "Unhandled rejection: boom",
      "[policy-gates] gate 6b1f could not write its log entry: MongoServerError",
    ];
    expect(unexpectedLogLines([...provoked, ...others].join("\n"))).toEqual(others);
  });
});
