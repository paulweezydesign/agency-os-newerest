import { revalidatePath } from "next/cache";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import type { AuthSession } from "@/lib/auth/session-context";
import {
  createGateWorld,
  email,
  lostResponse,
  operator,
  RESEND_REFUSED,
  RESEND_SENT,
  TENANT,
  type GateWorld,
} from "./testing/gate-world";

const mocks = vi.hoisted(() => ({ world: undefined as GateWorld | undefined }));

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/policy-gates/get-policy-gate-service", () => ({
  getPolicyGateService: async () => mocks.world!.service,
}));

import { decidePolicyGateAction, requestClientEmailGateAction } from "./actions";

const signIn = (session: AuthSession) => {
  vi.mocked(auth as unknown as () => Promise<AuthSession>).mockResolvedValue(session);
};

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};

describe("requestClientEmailGateAction", () => {
  beforeEach(() => {
    mocks.world = createGateWorld();
    signIn(operator);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("queues exactly what was typed, and nothing is sent", async () => {
    const result = await requestClientEmailGateAction({}, form({ ...email, to: " lead@client.test " }));

    expect(result).toEqual({ success: "Email queued for approval. Nothing is sent until it is approved." });
    const [gate] = await mocks.world!.service.list("tenant-default");
    expect(gate).toMatchObject({ actionType: "client_email", status: "pending", payload: email });
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard/policy-gates");
  });

  it.each([
    [{ subject: "Kickoff", body: "Hello" }, { to: "The recipient must be one email address such as name@example.com, without a display name." }],
    [{ ...email, to: "Lead <lead@client.test>" }, { to: "The recipient must be one email address such as name@example.com, without a display name." }],
    [{ to: "lead@client.test", subject: "Kickoff" }, { body: "The email has no body." }],
    [{ to: "lead@client.test", body: "Hello", subject: " " }, { subject: "The email has no subject." }],
    [{ subject: " " }, { to: "The recipient must be one email address such as name@example.com, without a display name.", subject: "The email has no subject.", body: "The email has no body." }],
  ])("refuses %j without queuing a gate that could never be sent", async (fields, fieldErrors) => {
    const result = await requestClientEmailGateAction({}, form(fields));

    const count = Object.keys(fieldErrors).length;
    expect(result).toEqual({
      error: count === 1
        ? "Nothing was saved: one field needs a change."
        : `Nothing was saved: ${count} fields need a change.`,
      fieldErrors,
    });
    expect(await mocks.world!.service.list("tenant-default")).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses a Client", async () => {
    signIn({ user: { ...operator.user, role: "client" } });

    expect(await requestClientEmailGateAction({}, form(email))).toEqual({ error: "Forbidden" });
  });
});

describe("decidePolicyGateAction", () => {
  beforeEach(() => {
    mocks.world = createGateWorld();
    signIn(operator);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const queued = () => mocks.world!.request("client_email", email);

  it("reports the Resend message id of a sent email and refreshes the queue", async () => {
    const gate = await queued();
    const scripted = mocks.world!.script([RESEND_SENT]);

    const result = await decidePolicyGateAction(gate.id, "approve");

    expect(result).toEqual({ success: `Sent through Resend. Resend message id: ${RESEND_SENT.json.id}.` });
    expect(scripted.requests).toHaveLength(1);
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard/policy-gates");
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard");
  });

  it("refuses while Resend is not connected and leaves the gate pending", async () => {
    delete mocks.world!.env.RESEND_API_KEY;
    const gate = await queued();
    const scripted = mocks.world!.script([]);

    const result = await decidePolicyGateAction(gate.id, "approve");

    expect(result).toEqual({
      error: "Approval not recorded. Email delivery (Resend) is not connected. Set RESEND_API_KEY in the server environment.",
    });
    expect(scripted.requests).toHaveLength(0);
    expect((await mocks.world!.stored(gate)).status).toBe("pending");
  });

  it("refuses an invalid saved action without refreshing", async () => {
    // Stored without the request's check, like a gate queued before requests were checked.
    const gate = await mocks.world!.gates.create({ tenantId: TENANT, actionType: "client_email",
      payload: { ...email, body: "" }, requestedBy: "agent-operator:user-operator", correlationId: "corr-stored" });
    mocks.world!.script([]);

    const result = await decidePolicyGateAction(gate.id, "approve");

    expect(result.error).toBe(
      "Approval not recorded. The saved action is invalid: The email has no body. Deny it and request a corrected action.");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refreshes the queue when the provider refused after the claim", async () => {
    const gate = await queued();
    mocks.world!.script([RESEND_REFUSED]);

    const result = await decidePolicyGateAction(gate.id, "approve");

    expect(result.error).toMatch(/^Approved, but the action failed\. Nothing left AgencyOS\./);
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard/policy-gates");
    expect(revalidatePath).not.toHaveBeenCalledWith("/dashboard");
  });

  it("refreshes the queue when the outcome is unknown, and never says it was sent", async () => {
    const gate = await queued();
    mocks.world!.script([lostResponse(), lostResponse(), lostResponse()]);

    const result = await decidePolicyGateAction(gate.id, "approve");

    expect(result.success).toBeUndefined();
    expect(result.error).toMatch(/^Outcome unknown/);
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard/policy-gates");
  });

  it("refreshes the queue when someone else already decided", async () => {
    const gate = await queued();
    await mocks.world!.decide(gate.id, "deny");
    vi.mocked(revalidatePath).mockClear();

    const result = await decidePolicyGateAction(gate.id, "approve");

    expect(result).toEqual({ error: "Policy gate already decided" });
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard/policy-gates");
  });

  it("denies without contacting a provider", async () => {
    const gate = await queued();
    const scripted = mocks.world!.script([]);

    expect(await decidePolicyGateAction(gate.id, "deny")).toEqual({ success: "Denied. Nothing was sent or charged." });
    expect(scripted.requests).toHaveLength(0);
  });
});
