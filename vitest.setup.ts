import { INTEGRATIONS } from "@/lib/integrations/registry";

/**
 * Tests run inside deployment builds (Vercel runs `npm run build`, which runs
 * the suite with the deployment's environment variables). Two guards keep a
 * test from ever reaching a real provider there:
 *
 * 1. Every integration credential is removed from the test process, so a
 *    factory always sees "not connected" unless a test stubs a placeholder.
 * 2. fetch refuses any host but loopback. Tests that need HTTP inject a
 *    scripted fetch or stub the global for their own duration.
 */

// AUTH_URL is shared with sign-in; it is not a credential.
const SHARED_VARIABLES = new Set(["AUTH_URL"]);

const integrationVariables = new Set<string>();
for (const definition of Object.values(INTEGRATIONS)) {
  for (const spec of definition.required) {
    for (const name of typeof spec === "string" ? [spec] : spec) {
      integrationVariables.add(name);
    }
  }
  for (const name of "optional" in definition ? definition.optional : []) {
    integrationVariables.add(name);
  }
}

for (const name of integrationVariables) {
  if (!SHARED_VARIABLES.has(name)) {
    delete process.env[name];
  }
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const realFetch = globalThis.fetch;

const requestUrl = (input: Parameters<typeof fetch>[0]): URL =>
  new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
  );

globalThis.fetch = (async (input, init) => {
  const url = requestUrl(input);
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error(
      `Tests may not reach ${url.host}. Inject a scripted fetch instead.`,
    );
  }
  return realFetch(input, init);
}) as typeof fetch;
