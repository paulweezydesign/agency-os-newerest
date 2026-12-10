import { beforeEach, describe, expect, it, vi } from "vitest";
import { createInMemoryPolicyGateRepository } from "./policy-gate-repository";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
const mocks = vi.hoisted(() => ({ repo: vi.fn(), logs: vi.fn(), provider: vi.fn(() => { throw new Error("Provider factory forbidden"); }) }));
vi.mock("@/lib/db/mongodb", () => ({ connectMongo: vi.fn() }));
vi.mock("./mongoose-policy-gate-repository", () => ({ createMongoosePolicyGateRepository: mocks.repo }));
vi.mock("@/lib/agent-action-logs/mongoose-agent-action-log-repository", () => ({ createMongooseAgentActionLogRepository: mocks.logs }));
vi.mock("@/lib/email/get-resend-client", () => ({ getResendClient: mocks.provider }));
vi.mock("@/lib/slack/get-slack-notifier", () => ({ getSlackNotifier: mocks.provider }));
vi.mock("@/lib/stripe/get-stripe-client", () => ({ getStripeClient: mocks.provider }));
import { getPolicyGateService } from "./get-policy-gate-service";
import { createPolicyGateService } from "./policy-gate-service";
import { handleDecidePolicyGate } from "./policy-gates-api";
describe("foundation-shaped synthetic gate wiring", () => {
  beforeEach(() => vi.clearAllMocks());
  it("approves a persisted dryRun gate without constructing any provider", async () => {
    const repo = createInMemoryPolicyGateRepository();
    mocks.repo.mockReturnValue(repo);
    mocks.logs.mockReturnValue(createInMemoryAgentActionLogRepository());
    const gate = await repo.create({ tenantId: "test", actionType: "client_email", payload: { to: "lead@example.test" }, requestedBy: "test", correlationId: "test", dryRun: true });
    const service = await getPolicyGateService();
    const done = await service.approve({ tenantId: "test", gateId: gate.id, decidedBy: "test", correlationId: "test" });
    expect(done.effectReceipt?.mode).toBe("dry-run");
    expect(done.effectRan).toBe(true);
    expect(mocks.provider).not.toHaveBeenCalled();
  });
  it.each([
    { actionType: "client_email", payload: { to: "lead@example.test", body: "Test" } },
    { actionType: "client_email", payload: { to: "Lead <lead@example.test>", subject: "Test", body: "Test" } },
    { actionType: "invoice_or_deposit", payload: { projectId: "test-project" } },
  ] as const)("keeps malformed $actionType approvals pending and deniable", async ({ actionType, payload }) => {
    const repo = createInMemoryPolicyGateRepository();
    const logs = createInMemoryAgentActionLogRepository();
    mocks.repo.mockReturnValue(repo);
    mocks.logs.mockReturnValue(logs);
    const gate = await repo.create({ tenantId: "test", actionType, payload, requestedBy: "test", correlationId: "test" });
    const service = await getPolicyGateService();
    const session = { user: { id: "test", role: "agent-operator", tenantId: "test" } };
    const result = await handleDecidePolicyGate({ session, service, gateId: gate.id, body: { decision: "approve" } });
    expect(result).toMatchObject({ status: 400 });
    expect(await repo.getByTenantAndId("test", gate.id)).toMatchObject({ status: "pending", effectRan: false });
    expect(await logs.listByCorrelationId("test", "test")).toEqual([]);
    expect(mocks.provider).not.toHaveBeenCalled();
    expect((await repo.getByTenantAndId("test", gate.id))?.decidedBy).toBeUndefined();
    const denial = createPolicyGateService(repo, logs, mocks.provider);
    expect(await denial.deny({ tenantId: "test", gateId: gate.id, decidedBy: "test", correlationId: "test" })).toMatchObject({ status: "denied", effectRan: false });
  });
  it("refuses a valid client_email with 409 while Resend is not connected", async () => {
    const repo = createInMemoryPolicyGateRepository();
    const logs = createInMemoryAgentActionLogRepository();
    mocks.repo.mockReturnValue(repo);
    mocks.logs.mockReturnValue(logs);
    const gate = await repo.create({ tenantId: "test", actionType: "client_email",
      payload: { to: "lead@example.test", subject: "Test", body: "Test" }, requestedBy: "test", correlationId: "test" });
    const service = await getPolicyGateService();
    const session = { user: { id: "test", role: "agent-operator", tenantId: "test" } };

    const result = await handleDecidePolicyGate({ session, service, gateId: gate.id, body: { decision: "approve" } });

    expect(result).toMatchObject({ status: 409, body: { error: expect.stringContaining("RESEND_API_KEY") } });
    const stored = await repo.getByTenantAndId("test", gate.id);
    expect(stored).toMatchObject({ status: "pending", effectStatus: "idle" });
    expect(stored?.decidedBy).toBeUndefined();
    expect(await logs.listByCorrelationId("test", "test")).toEqual([]);
    expect(mocks.provider).not.toHaveBeenCalled();
  });
});
