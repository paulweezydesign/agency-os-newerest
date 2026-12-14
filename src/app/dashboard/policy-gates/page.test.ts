import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import type { AuthSession } from "@/lib/auth/session-context";
import {
  createGateWorld,
  operator,
  produceEveryOutcome,
  RESEND_ENV,
  RESEND_SENT,
  SESSION_ID,
  SESSION_URL,
  type GateWorld,
} from "./testing/gate-world";

const mocks = vi.hoisted(() => ({ world: undefined as GateWorld | undefined }));

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));
vi.mock("@/lib/policy-gates/get-policy-gate-service", () => ({
  getPolicyGateService: async () => mocks.world!.service,
}));
vi.mock("@/lib/policy-gates/mongoose-policy-gate-repository", () => ({
  createMongoosePolicyGateRepository: () => mocks.world!.gates,
}));

import PolicyGatesPage from "./page";

const signIn = (session: AuthSession) => {
  vi.mocked(auth as unknown as () => Promise<AuthSession>).mockResolvedValue(session);
};

const render = async (gateId?: string) =>
  renderToStaticMarkup(await PolicyGatesPage({ searchParams: Promise.resolve({ gateId }) }));

// The list item of one gate.
const cardOf = (html: string, gateId: string) => {
  const start = html.indexOf(`id="gate-${gateId}"`);
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</li>", start));
};

const stubServerEnv = (values: Record<string, string>) => {
  for (const name of ["RESEND_API_KEY", "AGENCYOS_EMAIL_FROM", "STRIPE_SECRET_KEY", "AGENCYOS_APP_URL", "AUTH_URL",
    "STRIPE_WEBHOOK_SECRET"]) {
    vi.stubEnv(name, values[name] ?? "");
  }
};

describe("policy gate queue page", () => {
  beforeEach(() => {
    mocks.world = createGateWorld();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("sends an anonymous visitor to sign in", async () => {
    signIn(null);

    await expect(render()).rejects.toThrow("redirect:/signin");
  });

  it("shows what really happened to every gate, and never a success that did not happen", async () => {
    signIn(operator);
    stubServerEnv(RESEND_ENV);
    const gates = await produceEveryOutcome(mocks.world!);

    const html = await render();

    expect(html).not.toMatch(/execution:|succeeded/);
    expect(cardOf(html, gates.sent.id)).toContain("Sent through Resend.");
    expect(cardOf(html, gates.sent.id)).toContain(RESEND_SENT.json.id);

    const checkout = cardOf(html, gates.checkout.id);
    expect(checkout).toContain("Stripe Checkout Session created.");
    expect(checkout).toContain(SESSION_ID);
    expect(checkout).toContain(`href="${SESSION_URL}"`);
    expect(checkout).toContain(`href="/dashboard/projects/${gates.project.id}"`);

    const failed = cardOf(html, gates.failed.id);
    expect(failed).toContain("Failed. Nothing left AgencyOS.");
    expect(failed).toContain("Reason: ");
    expect(failed).toContain("The domain example.test is not verified.");
    expect(failed).toContain("The action can be requested again.");

    const unknown = cardOf(html, gates.unknown.id);
    expect(unknown).toContain("Outcome unknown. Resend may have acted.");
    expect(unknown).toContain("Look in Resend&#x27;s sent emails for this email to lead@client.test");

    const unrecorded = cardOf(html, gates.unrecorded.id);
    expect(unrecorded).toContain("Outcome unknown. Stripe may have acted.");
    expect(unrecorded).toContain("AgencyOS could not record the result.");
    expect(unrecorded).toContain(`metadata has gateId ${gates.unrecorded.id}`);
    expect(unrecorded).toContain(SESSION_ID);
    expect(unrecorded).not.toContain("href=\"https://checkout.stripe.com");
    expect(unrecorded).toContain("a payment through it is not credited automatically");

    expect(cardOf(html, gates.interrupted.id)).toContain("Possibly interrupted.");
    expect(cardOf(html, gates.denied.id)).toContain("Denied. Nothing was sent or charged.");
    expect(cardOf(html, gates.dryRun.id)).toContain("Dry run recorded. Nothing was sent.");
    expect(cardOf(html, gates.dryRunUnrecorded.id)).toContain("Recover dry run");
    for (const gate of [gates.sent, gates.checkout, gates.failed, gates.unknown, gates.unrecorded,
      gates.interrupted, gates.denied, gates.dryRun]) {
      expect(cardOf(html, gate.id)).not.toContain("<button");
    }
  });

  it("says before approval whether the gate's service is connected, by variable name only", async () => {
    signIn(operator);
    stubServerEnv(RESEND_ENV);
    const gates = await produceEveryOutcome(mocks.world!);
    const historical = await mocks.world!.gates.create({ tenantId: "tenant-default",
      actionType: "client_email", payload: { executionMode: "dry-run" }, requestedBy: "operator",
      correlationId: "old" });

    const html = await render();

    const email = cardOf(html, gates.pendingEmail.id);
    expect(email).toContain("Email delivery (Resend) is connected. Approving sends this email through Resend.");
    expect(email).toContain(`aria-describedby="gate-${gates.pendingEmail.id}-connection"`);
    expect(email).toContain(`id="gate-${gates.pendingEmail.id}-connection"`);

    const deposit = cardOf(html, gates.pendingDeposit.id);
    expect(deposit).toContain(
      "Deposits (Stripe Checkout) is not connected, so approving is refused and the gate stays pending.");
    expect(deposit).toContain("STRIPE_SECRET_KEY");
    expect(deposit).toContain("AGENCYOS_APP_URL (or AUTH_URL)");
    expect(deposit).toContain("STRIPE_WEBHOOK_SECRET");
    expect(deposit).toMatch(/>Approve<span class="sr-only"> invoice_or_deposit [^<]+<\/span><\/button>/);

    const sow = cardOf(html, gates.pendingSow.id);
    expect(sow).toContain("owner@client.test");
    expect(sow).toContain("Statement of work: Website rebuild");
    expect(sow).toContain("Scope, timeline and price.");
    expect(sow).toContain("Approving sends this SOW, exactly as shown, through Resend.");
    const legacySow = cardOf(html, gates.pendingLegacySow.id);
    expect(legacySow).toContain("Deny it and send the SOW again from the Project page.");
    expect(legacySow).toMatch(/>Deny<span class="sr-only"> sow_send [^<]+<\/span><\/button>/);

    expect(cardOf(html, gates.pendingDryRun.id)).toContain("Dry run: approving records a receipt");
    const old = cardOf(html, historical.id);
    expect(old).toContain("Historical synthetic gate is undecided");
    expect(old).not.toContain("<button");

    for (const value of Object.values(RESEND_ENV)) {
      expect(html).not.toContain(value);
    }
  });

  it("warns that approving is refused while a setting is set but unusable", async () => {
    signIn(operator);
    stubServerEnv({ ...RESEND_ENV, AGENCYOS_EMAIL_FROM: "not an address" });
    const gate = await mocks.world!.request("client_email", { to: "lead@client.test", subject: "Hi", body: "Hello" });

    const card = cardOf(await render(), gate.id);

    expect(card).toContain("is set up, but approving is refused and the gate stays pending");
    expect(card).toContain("AGENCYOS_EMAIL_FROM is set but cannot be used.");
    expect(card).not.toContain("Still to set");
    expect(card).not.toContain("not an address");
  });

  it("describes the real email request, with no demo copy and no default recipient", async () => {
    signIn(operator);
    stubServerEnv({});

    const html = await render();

    expect(html).toContain("Request a client email");
    expect(html).toContain("approving sends the email through Resend");
    expect(html).toContain("Email delivery (Resend) is not connected, so approving is refused");
    expect(html).toMatch(/RESEND_API_KEY.*AGENCYOS_EMAIL_FROM/);
    expect(html).not.toMatch(/demo/i);
    expect(html).not.toContain("example.com");
    const to = html.match(/<input[^>]*name="to"[^>]*>/)?.[0];
    expect(to).toBeDefined();
    expect(to).not.toMatch(/\svalue=/);
    expect(to).toMatch(/\srequired=""/);
    expect(html.match(/<textarea[^>]*name="body"[^>]*>(.*?)<\/textarea>/)?.[1]).toBe("");
  });

  it("shows a linked gate that is older than the listed ones", async () => {
    signIn(operator);
    const gate = await mocks.world!.request("client_email", { to: "lead@client.test", subject: "Hi", body: "Hello" });
    vi.spyOn(mocks.world!.service, "list").mockResolvedValue([]);

    const html = await render(gate.id);

    expect(cardOf(html, gate.id)).toContain("client_email");
  });
});
