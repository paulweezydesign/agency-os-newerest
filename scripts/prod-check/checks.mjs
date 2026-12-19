import { LISTED_ACCOUNT } from "./config.mjs";

const HEADERS = {
  "x-frame-options": /^DENY$/i,
  "x-content-type-options": /^nosniff$/i,
  "referrer-policy": /^strict-origin-when-cross-origin$/i,
  "permissions-policy": /camera=\(\)/,
};
// An API route and a static file only forbid framing. A page has the policy src/middleware.ts
// gives it on a production build, with the nonce of its request.
const FRAME_POLICY = /^frame-ancestors 'none'$/;
const PAGE_POLICY = /^default-src 'self'; script-src 'self' 'nonce-([A-Za-z0-9+/]+={0,2})' 'strict-dynamic'; style-src 'self' 'nonce-\1'; img-src 'self' blob: data:; font-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'$/;
const nonceOf = response => response.headers.get("content-security-policy")?.match(PAGE_POLICY)?.[1];
// Every service with a connection test. With no key set, each must refuse without calling out.
export const SERVICES = ["resend", "stripe", "slack", "github", "linear", "monday", "figma", "openai"];

// Writes a signed-out caller must be refused before anything is said about configuration.
const SIGNED_OUT_WRITES = [
  ["/api/clients", { name: "Signed-out write" }],
  ["/api/agents/project-manager/chat", { message: "Signed-out message" }],
  ["/api/rag/query", { query: "signed-out question" }],
];
// What needs the AI model, which is not connected: each must refuse at once and name the variable.
const NEEDS_AI_MODEL = [
  ["/api/agents/project-manager/chat", { message: "Is anyone there?" }],
  ["/api/agents/research/chat", { message: "Is anyone there?", stream: true }],
  ["/api/rag/query", { query: "anything" }],
];

const toSignIn = response => [302, 307].includes(response.status) && /\/signin(\?|$)/.test(response.headers.get("location") ?? "");
const cookiesOf = response => response.headers.getSetCookie().map(cookie => cookie.split(";")[0]).join("; ");

/**
 * What anyone on the internet can reach: the health check, the headers, and nothing else.
 * @param {{ get: Function, check: Function, url: string, seedAdmin: { email: string, password: string } }} context
 */
export async function signedOutChecks({ get, check, url, seedAdmin }) {
  const health = await get("/api/health");
  const healthBody = await health.text();
  check("GET /api/health answers 200 {\"status\":\"ok\"}", health.status === 200 && healthBody === '{"status":"ok"}', `${health.status} ${healthBody.slice(0, 80)}`);
  check("GET /api/health is not cached", /no-store/.test(health.headers.get("cache-control") ?? ""), health.headers.get("cache-control") ?? "no Cache-Control");
  for (const method of ["POST", "PUT", "DELETE"]) {
    const refused = await get("/api/health", { method });
    check(`${method} /api/health is refused`, refused.status === 405, String(refused.status));
  }

  const page = await get("/signin");
  const html = await page.text();
  const asset = html.match(/\/_next\/static\/[^"']+\.(?:js|css)/)?.[0];
  const sent = [["/signin", page, PAGE_POLICY], ["/api/health", health, FRAME_POLICY], [asset ?? "a static file", asset ? await get(asset) : undefined, FRAME_POLICY]];
  for (const [label, response, policy] of sent) {
    const wanted = Object.entries({ ...HEADERS, "content-security-policy": policy });
    const wrong = response ? wanted.filter(([name, value]) => !value.test(response.headers.get(name) ?? "")).map(([name]) => name) : ["no static file found on the sign-in page"];
    check(`the five security headers arrive on ${label}`, wrong.length === 0, wrong.length ? `missing or wrong: ${wrong.join(", ")}` : "");
  }
  // Next.js writes the nonce on its scripts only while it renders the request; the policy blocks any script without it.
  const nonce = nonceOf(page);
  const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map(([tag]) => tag);
  const withoutNonce = scripts.filter(tag => !nonce || !tag.includes(` nonce="${nonce}"`));
  check("every script on the sign-in page carries the nonce of its policy", scripts.length > 0 && withoutNonce.length === 0,
    `${withoutNonce.length} of ${scripts.length} without it${withoutNonce.length ? `, such as ${withoutNonce[0].slice(0, 80)}` : ""}`);
  const nextNonce = nonceOf(await get("/signin"));
  check("the sign-in page gets a new nonce on every request", Boolean(nonce && nextNonce) && nonce !== nextNonce, "");
  check("no X-Powered-By header is sent", !page.headers.has("x-powered-by"), page.headers.get("x-powered-by") ?? "");

  // Demo sign-in must not exist in a production build, even with its flag set.
  check("the sign-in page shows no local demo form", page.status === 200 && !/Local development login|type="password"/i.test(html), `status ${page.status}`);
  const providers = await get("/api/auth/providers");
  const providerList = await providers.text();
  check("Auth.js lists no password provider", providers.status === 200 && !/credentials/i.test(providerList), providerList.slice(0, 120));
  const csrf = await get("/api/auth/csrf");
  const { csrfToken } = await csrf.json();
  const attempt = await get("/api/auth/callback/credentials", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookiesOf(csrf) },
    body: new URLSearchParams({ csrfToken, email: seedAdmin.email, password: seedAdmin.password, callbackUrl: `${url}/dashboard` }),
  });
  const issued = attempt.headers.getSetCookie().some(cookie => /session-token=[^;]{20,}/.test(cookie));
  check("a seed password gets no session", !issued, `status ${attempt.status}`);
  const after = await get("/api/auth/session", { headers: { cookie: cookiesOf(attempt) } });
  const afterBody = await after.text();
  check("no session exists afterwards", afterBody === "null" || afterBody === "{}", afterBody.slice(0, 80));

  for (const path of ["/dashboard", "/dashboard/clients", "/dashboard/policy-gates", "/portal"]) {
    const response = await get(path);
    check(`signed out, ${path} redirects to sign-in`, toSignIn(response), `${response.status} ${response.headers.get("location") ?? ""}`);
  }
  for (const path of ["/api/clients", "/api/policy-gates", "/api/sync-logs"]) {
    const response = await get(path);
    check(`signed out, GET ${path} answers 401`, response.status === 401, String(response.status));
  }
  for (const [path, body] of SIGNED_OUT_WRITES) {
    const response = await get(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    check(`signed out, POST ${path} answers 401`, response.status === 401, String(response.status));
  }
  for (const path of ["/", "/pay/thank-you", "/pay/cancelled"]) {
    const response = await get(path);
    check(`${path} is public`, response.status === 200, String(response.status));
  }
  for (const provider of ["stripe", "linear", "monday"]) {
    const response = await get(`/api/webhooks/${provider}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    check(`an unsigned ${provider} webhook is refused while its secret is unset`, response.status === 503, String(response.status));
  }
}

/**
 * Sessions the build must refuse although each is encrypted with its own AUTH_SECRET
 * or shaped like a real one.
 * @param {{ get: Function, check: Function, cookies: Record<string, string> }} context
 */
export async function refusedSessionChecks({ get, check, cookies }) {
  for (const [who, cookie] of [
    ["a GitHub account that is not on the allowlist", cookies.unlisted],
    ["a local demo session of the seed admin", cookies.demo],
    ["a session encrypted with another secret", cookies.otherSecret],
  ]) {
    const page = await get("/dashboard", { headers: { cookie } });
    const api = await get("/api/clients", { headers: { cookie } });
    check(`${who} is sent to sign-in and gets 401 from the API`, toSignIn(page) && api.status === 401, `page ${page.status}, API ${api.status}`);
  }
}

/**
 * An operator on the allowlist, on a production build with a real database.
 * @param {{ get: Function, check: Function, cookie: string, clientName: string }} context
 * @returns {Promise<string | undefined>} the id of the Client it created
 */
export async function signedInChecks({ get, check, cookie, clientName }) {
  const signedIn = { cookie };
  const session = await (await get("/api/auth/session", { headers: signedIn })).json().catch(() => null);
  check("an allowlisted GitHub account is an admin in the one tenant",
    session?.user?.id === `github:${LISTED_ACCOUNT}` && session.user.role === "admin" && session.user.tenantId === "tenant-default",
    JSON.stringify(session?.user ?? null).slice(0, 120));

  for (const path of ["/dashboard", "/dashboard/clients", "/dashboard/policy-gates", "/dashboard/connections", "/dashboard/agents"]) {
    const response = await get(path, { headers: signedIn });
    check(`signed in, ${path} renders`, response.status === 200, String(response.status));
  }
  const portal = await get("/portal", { headers: signedIn });
  check("an operator is sent from the client portal back to the dashboard",
    [302, 307].includes(portal.status) && /\/dashboard$/.test(portal.headers.get("location") ?? ""), `${portal.status} ${portal.headers.get("location") ?? ""}`);

  const created = await get("/api/clients", {
    method: "POST", headers: { ...signedIn, "content-type": "application/json" },
    body: JSON.stringify({ name: clientName, contactEmail: "prod-check@example.test" }),
  });
  const createdBody = await created.json().catch(() => ({}));
  const clientId = createdBody.id;
  check("POST /api/clients stores a Client", created.status === 201 && typeof clientId === "string", `${created.status} ${JSON.stringify(createdBody).slice(0, 120)}`);

  const list = await (await get("/api/clients", { headers: signedIn })).text();
  check("GET /api/clients returns it with its contact email", list.includes(clientName) && list.includes("prod-check@example.test"), list.slice(0, 120));
  const listPage = await (await get("/dashboard/clients", { headers: signedIn })).text();
  check("the Clients page shows it, so the page is rendered per request", listPage.includes(clientName), "");
  if (clientId) {
    const clientPage = await get(`/dashboard/clients/${clientId}`, { headers: signedIn });
    check("the Client's own page renders", clientPage.status === 200 && (await clientPage.text()).includes(clientName), String(clientPage.status));
  }

  const connections = await (await get("/dashboard/connections", { headers: signedIn })).text();
  check("the connections page shows every service as not connected", !/>\s*Connected\s*</.test(connections) && /Not connected/.test(connections), "");
  for (const service of SERVICES) {
    const response = await get(`/api/integrations/${service}/check`, { method: "POST", headers: signedIn });
    const body = await response.text();
    check(`${service}: the connection test refuses and names what is missing`, response.status === 503 && /not connected/i.test(body), `${response.status} ${body.slice(0, 100)}`);
  }
  for (const [path, body] of NEEDS_AI_MODEL) {
    const started = Date.now();
    const response = await get(path, { method: "POST", headers: { ...signedIn, "content-type": "application/json" }, body: JSON.stringify(body) });
    const text = await response.text();
    check(`POST ${path} refuses at once while the AI model is not connected`,
      response.status === 503 && /not connected/i.test(text) && text.includes("OPENAI_API_KEY") && Date.now() - started < 5000,
      `${response.status} after ${Date.now() - started} ms ${text.slice(0, 100)}`);
  }
  return clientId;
}

/**
 * After the app process has been stopped and started again on the same database.
 * @param {{ get: Function, check: Function, cookie: string, clientName: string }} context
 */
export async function afterRestartChecks({ get, check, cookie, clientName }) {
  const health = await get("/api/health");
  check("after a restart, the health check answers 200", health.status === 200, String(health.status));
  const list = await (await get("/api/clients", { headers: { cookie } })).text();
  check("after a restart, the Client is still there with its contact email", list.includes(clientName) && list.includes("prod-check@example.test"), list.slice(0, 120));
}
