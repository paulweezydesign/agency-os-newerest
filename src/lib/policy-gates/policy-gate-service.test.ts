import { afterEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { IntegrationError } from "@/lib/integrations/errors";
import { notConfiguredError } from "@/lib/integrations/registry";
import { createInMemoryPolicyGateRepository } from "./policy-gate-repository";
import {
  createPolicyGateService,
  InvalidPolicyGateRequestError,
  PolicyGateEffectNotStartedError,
  PolicyGateNotConnectedError,
} from "./policy-gate-service";

const createService = () => {
  const repository = createInMemoryPolicyGateRepository();
  const actionLogs = createInMemoryAgentActionLogRepository();
  const runEffect = vi.fn(async () => ({ sent: true }));
  const service = createPolicyGateService(repository, actionLogs, runEffect);
  return { service, actionLogs, runEffect };
};

const networkError = () =>
  Object.assign(new Error("connect to db-host:27017 failed"), { name: "MongoNetworkError" });

// Stores every log entry but the error entries, which fail as a driver's write can.
const refusingErrorEntries = () => {
  const actionLogs = createInMemoryAgentActionLogRepository();
  const append = actionLogs.append.bind(actionLogs);
  vi.spyOn(actionLogs, "append").mockImplementation((entry) => entry.status === "error"
    ? Promise.reject(networkError())
    : append(entry));
  return actionLogs;
};

describe("createPolicyGateService", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    { payload: { to: "different@example.test" } },
    { dryRun: true },
    { actionType: "sow_send" as const },
    { projectId: "other-project" },
  ])("rejects reuse of a request key with conflicting input %j", async (change) => {
    const notifier = { notifyPolicyGate: vi.fn() };
    const repository = createInMemoryPolicyGateRepository();
    const service = createPolicyGateService(repository,
      createInMemoryAgentActionLogRepository(), vi.fn(), notifier);
    const input = { tenantId: "tenant-a", actionType: "client_email" as const,
      payload: { to: "lead@example.test" }, requestedBy: "operator",
      correlationId: "immutable", requestKey: "stable" };
    await service.request(input);
    notifier.notifyPolicyGate.mockClear();
    await expect(service.request({ ...input, ...change })).rejects.toThrow("different input");
    expect(notifier.notifyPolicyGate).not.toHaveBeenCalled();
    expect(await service.list("tenant-a")).toHaveLength(1);
  });

  it.each([
    { when: "after it", send: async (request: (correlationId: string) => Promise<unknown>) =>
      [await request("first"), await request("retry")] },
    { when: "beside it", send: (request: (correlationId: string) => Promise<unknown>) =>
      Promise.all([request("first"), request("retry")]) },
  ])("answers a repeat of a keyed request sent $when with the stored gate, and writes its entry and notice once", async ({ send }) => {
    const notifier = { notifyPolicyGate: vi.fn(async () => {}) };
    const repository = createInMemoryPolicyGateRepository();
    const actionLogs = createInMemoryAgentActionLogRepository();
    const service = createPolicyGateService(repository, actionLogs, vi.fn(), notifier);
    const request = (correlationId: string) => service.request({ tenantId: "tenant-a",
      actionType: "invoice_or_deposit", payload: { kind: "deposit", amount: 500 }, projectId: "project-1",
      requestedBy: "operator", correlationId, requestKey: "form-key-1" });

    const [first, retry] = await send(request);

    expect(retry).toEqual(first);
    expect(await repository.listByTenant("tenant-a")).toEqual([first]);
    const { entries } = await actionLogs.listPage({ tenantId: "tenant-a", limit: 10 });
    expect(entries.map((entry) => entry.toolName)).toEqual(["policyGates.request"]);
    expect(notifier.notifyPolicyGate).toHaveBeenCalledTimes(1);
  });

  it("records one durable dry-run receipt without invoking effects or notifications", async () => {
    const repository = createInMemoryPolicyGateRepository();
    const runEffect = vi.fn(async () => { throw new Error("Live effects forbidden"); });
    const notifier = { notifyPolicyGate: vi.fn() };
    const service = createPolicyGateService(repository,
      createInMemoryAgentActionLogRepository(), runEffect, notifier);
    const request = { tenantId: "tenant-a", actionType: "client_email" as const,
      payload: { to: "lead@example.test" }, requestedBy: "operator",
      correlationId: "dry-run", dryRun: true, requestKey: "run-1:email" };
    const [gate, retry] = await Promise.all([service.request(request), service.request(request)]);
    expect(gate.id).toBe(retry.id);
    const decision = { tenantId: "tenant-a", gateId: gate.id,
      decidedBy: "operator", correlationId: "dry-run" };
    const approved = await service.approve(decision);
    const recovered = await service.recover(decision);
    expect(approved.effectReceipt).toEqual(recovered.effectReceipt);
    expect(approved).toMatchObject({ effectRan: true, effectStatus: "succeeded",
      effectReceipt: { key: `policy-gate:${gate.id}`, mode: "dry-run" } });
    expect(runEffect).not.toHaveBeenCalled();
    expect(notifier.notifyPolicyGate).not.toHaveBeenCalled();
  });

  it("preserves failed dry runs for explicit concurrent recovery", async () => {
    const repository = createInMemoryPolicyGateRepository();
    const complete = vi.spyOn(repository, "completeDryRun")
      .mockRejectedValueOnce(new Error("DB write interrupted"));
    const runEffect = vi.fn();
    const service = createPolicyGateService(repository,
      createInMemoryAgentActionLogRepository(), runEffect);
    const gate = await service.request({ tenantId: "tenant-a", actionType: "client_email",
      payload: { to: "lead@example.test" }, requestedBy: "operator",
      correlationId: "recover", dryRun: true });
    const decision = { tenantId: "tenant-a", gateId: gate.id,
      decidedBy: "operator", correlationId: "recover" };
    await expect(service.approve(decision)).rejects.toThrow("explicit recovery");
    expect(await repository.getByTenantAndId("tenant-a", gate.id)).toMatchObject({
      status: "approved", effectRan: false, effectStatus: "failed" });
    const [first, second] = await Promise.all([service.recover(decision), service.recover(decision)]);
    expect(first.effectReceipt).toEqual(second.effectReceipt);
    expect(first.effectRan).toBe(true);
    expect(complete).toHaveBeenCalledTimes(3);
    expect(runEffect).not.toHaveBeenCalled();
  });

  it("keeps a failed dry run recoverable when its error entry cannot be written", async () => {
    const repository = createInMemoryPolicyGateRepository();
    vi.spyOn(repository, "completeDryRun").mockRejectedValueOnce(new Error("DB write interrupted"));
    const service = createPolicyGateService(repository, refusingErrorEntries(), vi.fn());
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const gate = await service.request({ tenantId: "tenant-a", actionType: "client_email",
      payload: { to: "lead@example.test" }, requestedBy: "operator",
      correlationId: "recover", dryRun: true });
    const decision = { tenantId: "tenant-a", gateId: gate.id,
      decidedBy: "operator", correlationId: "recover" };

    await expect(service.approve(decision)).rejects.toThrow("Dry-run effect requires explicit recovery");

    expect(await repository.getByTenantAndId("tenant-a", gate.id)).toMatchObject({
      status: "approved", effectRan: false, effectStatus: "failed" });
    expect(logged.mock.calls.flat().join(" ")).toBe(
      `[policy-gates] gate ${gate.id} is recorded, but the policyGates.approve error entry failed: MongoNetworkError`);
    expect((await service.recover(decision)).effectRan).toBe(true);
  });

  it("keeps a receipt when completion succeeds but its response is lost", async () => {
    const repository = createInMemoryPolicyGateRepository();
    const original = repository.completeDryRun;
    vi.spyOn(repository, "completeDryRun").mockImplementationOnce(async (...args) => {
      await original(...args);
      throw new Error("Response lost");
    });
    const service = createPolicyGateService(repository,
      createInMemoryAgentActionLogRepository(), vi.fn());
    const gate = await service.request({ tenantId: "tenant-a", actionType: "client_email",
      payload: { to: "lead@example.test" }, requestedBy: "operator",
      correlationId: "lost-response", dryRun: true });
    const decision = { tenantId: "tenant-a", gateId: gate.id,
      decidedBy: "operator", correlationId: "lost-response" };
    await expect(service.approve(decision)).rejects.toThrow("explicit recovery");
    const stored = await repository.getByTenantAndId("tenant-a", gate.id);
    expect(stored).toMatchObject({ effectRan: true, effectStatus: "succeeded" });
    expect((await service.recover(decision)).effectReceipt).toEqual(stored?.effectReceipt);
  });

  it("never retries an ambiguous generic effect failure", async () => {
    const repository = createInMemoryPolicyGateRepository();
    const runEffect = vi.fn(async () => { throw new Error("Remote outcome unknown"); });
    const service = createPolicyGateService(repository,
      createInMemoryAgentActionLogRepository(), runEffect);
    const gate = await service.request({ tenantId: "tenant-a", actionType: "client_email",
      payload: { to: "lead@example.test" }, requestedBy: "operator", correlationId: "unknown" });
    const decision = { tenantId: "tenant-a", gateId: gate.id,
      decidedBy: "operator", correlationId: "unknown" };
    await expect(service.approve(decision)).rejects.toThrow("manual reconciliation");
    expect(await repository.getByTenantAndId("tenant-a", gate.id))
      .toMatchObject({ status: "approved", effectRan: false, effectStatus: "unknown" });
    await expect(service.approve(decision)).rejects.toThrow();
    await expect(service.recover(decision)).rejects.toThrow();
    expect(runEffect).toHaveBeenCalledTimes(1);
  });

  it.each(["person@example.com", "not-an-email", "lead@not.test.example.com"])
    ("rejects nonsynthetic dry-run address %s", async (to) => {
      const { service, runEffect } = createService();
      await expect(service.request({ tenantId: "tenant-a", actionType: "client_email",
        payload: { to }, requestedBy: "operator", correlationId: "invalid", dryRun: true }))
        .rejects.toThrow();
      expect(await service.list("tenant-a")).toHaveLength(0);
      expect(runEffect).not.toHaveBeenCalled();
    });

  it("claims simultaneous approvals before executing an effect", async () => {
    const { service, runEffect } = createService();
    const gate = await service.request({
      tenantId: "tenant-a", actionType: "client_email",
      payload: { to: "lead@example.test" }, requestedBy: "operator",
      correlationId: "concurrent-approval",
    });
    const decide = { tenantId: "tenant-a", gateId: gate.id,
      decidedBy: "operator", correlationId: "concurrent-approval" };
    const results = await Promise.allSettled([
      service.approve(decide), service.approve(decide),
    ]);
    expect(runEffect).toHaveBeenCalledTimes(1);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    await expect(service.approve(decide)).rejects.toThrow();
    expect(runEffect).toHaveBeenCalledTimes(1);
  });

  it("cannot deny a gate after approval has started its effect", async () => {
    const repository = createInMemoryPolicyGateRepository();
    let release!: () => void;
    let started!: () => void;
    const effectStarted = new Promise<void>((resolve) => { started = resolve; });
    const effectFinished = new Promise<void>((resolve) => { release = resolve; });
    const runEffect = vi.fn(async () => { started(); await effectFinished; });
    const service = createPolicyGateService(repository,
      createInMemoryAgentActionLogRepository(), runEffect);
    const gate = await service.request({ tenantId: "tenant-a",
      actionType: "client_email", payload: { to: "lead@example.test" },
      requestedBy: "operator", correlationId: "approval-denial-race" });
    const decide = { tenantId: "tenant-a", gateId: gate.id,
      decidedBy: "operator", correlationId: "approval-denial-race" };
    const approving = service.approve(decide);
    await effectStarted;
    const [denial] = await Promise.allSettled([service.deny(decide)]);
    release();
    await approving;
    expect(denial.status).toBe("rejected");
    expect(await repository.getByTenantAndId("tenant-a", gate.id))
      .toMatchObject({ status: "approved", effectRan: true });
    expect(runEffect).toHaveBeenCalledTimes(1);
  });

  it("creates a pending gate without running the side effect", async () => {
    const { service, runEffect, actionLogs } = createService();

    const gate = await service.request({
      tenantId: "tenant-a",
      actionType: "client_email",
      payload: { to: "client@example.com", subject: "Hello" },
      projectId: "proj-1",
      requestedBy: "project-manager",
      correlationId: "corr-req",
    });

    expect(gate.status).toBe("pending");
    expect(gate.effectRan).toBe(false);
    expect(runEffect).not.toHaveBeenCalled();

    const logs = await actionLogs.listByCorrelationId("tenant-a", "corr-req");
    expect(logs[0]).toMatchObject({
      toolName: "policyGates.request",
      status: "success",
    });
  });

  it("approve runs the effect once and deny never runs it", async () => {
    const { service, runEffect, actionLogs } = createService();

    const gate = await service.request({
      tenantId: "tenant-a",
      actionType: "sow_send",
      payload: { sowId: "sow-1" },
      requestedBy: "agent-operator",
      correlationId: "corr-a",
    });

    const approved = await service.approve({
      tenantId: "tenant-a",
      gateId: gate.id,
      decidedBy: "admin",
      correlationId: "corr-approve",
    });

    expect(approved.status).toBe("approved");
    expect(approved.effectRan).toBe(true);
    expect(runEffect).toHaveBeenCalledTimes(1);

    await expect(
      service.approve({
        tenantId: "tenant-a",
        gateId: gate.id,
        decidedBy: "admin",
        correlationId: "corr-approve-2",
      }),
    ).rejects.toThrow(/already approved|not pending/i);
    expect(runEffect).toHaveBeenCalledTimes(1);

    const deniedGate = await service.request({
      tenantId: "tenant-a",
      actionType: "invoice_or_deposit",
      payload: { amount: 500 },
      requestedBy: "project-manager",
      correlationId: "corr-b",
    });

    const denied = await service.deny({
      tenantId: "tenant-a",
      gateId: deniedGate.id,
      decidedBy: "agent-operator",
      correlationId: "corr-deny",
    });

    expect(denied.status).toBe("denied");
    expect(denied.effectRan).toBe(false);
    expect(runEffect).toHaveBeenCalledTimes(1);

    const approveLogs = await actionLogs.listByCorrelationId(
      "tenant-a",
      "corr-a",
    );
    const denyLogs = await actionLogs.listByCorrelationId(
      "tenant-a",
      "corr-b",
    );
    expect(approveLogs.find((log) => log.toolName === "policyGates.approve")?.input)
      .toMatchObject({ decisionCorrelationId: "corr-approve" });
    expect(denyLogs.find((log) => log.toolName === "policyGates.deny")?.input)
      .toMatchObject({ decisionCorrelationId: "corr-deny" });
  });

  describe("live effects", () => {
    const liveSetup = (runEffect = vi.fn(async (): Promise<unknown> => undefined),
      prepareEffect = vi.fn(async () => {})) => {
      const repository = createInMemoryPolicyGateRepository();
      const actionLogs = createInMemoryAgentActionLogRepository();
      const notifier = { notifyPolicyGate: vi.fn(async () => {}) };
      const service = createPolicyGateService(repository, actionLogs, runEffect, notifier, prepareEffect);
      const request = () => service.request({ tenantId: "tenant-a", actionType: "client_email",
        payload: { to: "lead@example.test" }, requestedBy: "operator", correlationId: "live" });
      const decide = (gateId: string) => ({ tenantId: "tenant-a", gateId,
        decidedBy: "operator", correlationId: "live-decision" });
      return { repository, actionLogs, notifier, service, request, decide, runEffect, prepareEffect };
    };

    it("passes the gate id and correlation id to the runner and stores its reference", async () => {
      const runEffect = vi.fn(async () => ({ provider: "resend", id: "email-1" }));
      const { service, request, decide, prepareEffect } = liveSetup(runEffect);
      const gate = await request();

      const approved = await service.approve(decide(gate.id));

      expect(prepareEffect).toHaveBeenCalledWith(expect.objectContaining({ gateId: gate.id, correlationId: "live" }));
      expect(runEffect).toHaveBeenCalledWith(expect.objectContaining({ gateId: gate.id, correlationId: "live" }));
      expect(approved).toMatchObject({ effectStatus: "succeeded",
        effectReference: { provider: "resend", id: "email-1" } });
    });

    it("leaves the gate pending, unlogged and unrun when preparation refuses", async () => {
      const prepareEffect = vi.fn(async () => {
        throw new PolicyGateNotConnectedError(notConfiguredError("resend", {}));
      });
      const { repository, actionLogs, notifier, service, request, decide, runEffect } =
        liveSetup(undefined, prepareEffect);
      const gate = await request();
      notifier.notifyPolicyGate.mockClear();

      await expect(service.approve(decide(gate.id))).rejects.toThrow("RESEND_API_KEY");

      expect(await repository.getByTenantAndId("tenant-a", gate.id))
        .toMatchObject({ status: "pending", effectStatus: "idle" });
      expect((await actionLogs.listByCorrelationId("tenant-a", "live")).map((log) => log.toolName))
        .toEqual(["policyGates.request"]);
      expect(runEffect).not.toHaveBeenCalled();
      expect(notifier.notifyPolicyGate).not.toHaveBeenCalled();
      expect(await service.deny(decide(gate.id))).toMatchObject({ status: "denied" });
    });

    it("records a refusal that never left AgencyOS as failed with its reason", async () => {
      const runEffect = vi.fn(async () => {
        throw new IntegrationError("resend", "Resend refused the sender", { outcome: "not_performed", status: 403 });
      });
      const { repository, service, request, decide } = liveSetup(runEffect);
      const gate = await request();

      await expect(service.approve(decide(gate.id))).rejects.toThrow(
        "Nothing left AgencyOS. Resend refused the sender. The action can be requested again.");
      expect(await repository.getByTenantAndId("tenant-a", gate.id)).toMatchObject({
        status: "approved", effectRan: false, effectStatus: "failed", effectError: "Resend refused the sender" });
      await expect(service.approve(decide(gate.id))).rejects.toThrow(/already approved/);
      expect(runEffect).toHaveBeenCalledTimes(1);
    });

    it("records a runner that stopped before calling the provider as failed with its reason", async () => {
      const runEffect = vi.fn(async () => {
        throw new PolicyGateEffectNotStartedError("AgencyOS could not read the Project", new Error("Read failed"));
      });
      const { repository, service, request, decide } = liveSetup(runEffect);
      const gate = await request();

      await expect(service.approve(decide(gate.id))).rejects.toThrow(
        "Nothing left AgencyOS. AgencyOS could not read the Project. The action can be requested again.");
      expect(await repository.getByTenantAndId("tenant-a", gate.id)).toMatchObject({
        status: "approved", effectRan: false, effectStatus: "failed", effectError: "AgencyOS could not read the Project" });
    });

    it("records an ambiguous provider failure as unknown", async () => {
      const runEffect = vi.fn(async () => {
        throw new IntegrationError("resend", "Resend did not answer within 10000ms", { outcome: "unknown" });
      });
      const { repository, service, request, decide } = liveSetup(runEffect);
      const gate = await request();

      await expect(service.approve(decide(gate.id))).rejects.toThrow("manual reconciliation");
      expect(await repository.getByTenantAndId("tenant-a", gate.id)).toMatchObject({
        effectStatus: "unknown", effectError: "Resend did not answer within 10000ms" });
    });

    it("keeps the provider's reference on an unknown gate when its success cannot be recorded", async () => {
      const runEffect = vi.fn(async () => ({ provider: "resend", id: "email-1" }));
      const { repository, actionLogs, service, request, decide } = liveSetup(runEffect);
      vi.spyOn(repository, "completeEffect").mockRejectedValueOnce(new Error("Write failed"));
      const gate = await request();

      await expect(service.approve(decide(gate.id))).rejects.toThrow("manual reconciliation");

      expect(await repository.getByTenantAndId("tenant-a", gate.id)).toMatchObject({
        status: "approved", effectRan: false, effectStatus: "unknown",
        effectError: "effect_completion_unconfirmed", effectReference: { provider: "resend", id: "email-1" } });
      expect((await actionLogs.listByCorrelationId("tenant-a", "live"))
        .find((log) => log.toolName === "policyGates.approve")).toMatchObject({ status: "error",
        output: { completionUnconfirmed: true, effectReference: { provider: "resend", id: "email-1" } } });
      await expect(service.approve(decide(gate.id))).rejects.toThrow(/already approved/);
      expect(runEffect).toHaveBeenCalledTimes(1);
    });

    it("returns the recorded gate when the success log entry and the notice both fail", async () => {
      const runEffect = vi.fn(async () => ({ provider: "resend", id: "email-1" }));
      const { repository, actionLogs, notifier, service, request, decide } = liveSetup(runEffect);
      const gate = await request();
      vi.spyOn(actionLogs, "append").mockRejectedValue(new Error("Write failed"));
      notifier.notifyPolicyGate.mockRejectedValue(new Error("Slack unavailable"));
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

      const approved = await service.approve(decide(gate.id));

      expect(approved).toMatchObject({ status: "approved", effectRan: true, effectStatus: "succeeded",
        effectReference: { provider: "resend", id: "email-1" } });
      expect(await repository.getByTenantAndId("tenant-a", gate.id)).toEqual(approved);
      expect(logged).toHaveBeenCalledTimes(2);
      expect(logged.mock.calls.flat().join(" ")).not.toMatch(/Write failed|Slack unavailable/);
      expect(runEffect).toHaveBeenCalledTimes(1);
    });

    it("answers the stored gate when its request entry cannot be written", async () => {
      const { repository, actionLogs, notifier, request } = liveSetup();
      vi.spyOn(actionLogs, "append").mockRejectedValueOnce(networkError());
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

      const gate = await request();

      expect(await repository.listPendingByTenant("tenant-a")).toEqual([gate]);
      expect(await actionLogs.listByCorrelationId("tenant-a", "live")).toEqual([]);
      expect(notifier.notifyPolicyGate).toHaveBeenCalledWith(expect.objectContaining({ event: "requested", gate }));
      expect(logged.mock.calls.flat().join(" ")).toBe(
        `[policy-gates] gate ${gate.id} is recorded, but the policyGates.request entry failed: MongoNetworkError`);
    });

    it("answers the denied gate when its log entry cannot be written", async () => {
      const { repository, actionLogs, notifier, service, request, decide } = liveSetup();
      const gate = await request();
      vi.spyOn(actionLogs, "append").mockRejectedValueOnce(networkError());
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

      const denied = await service.deny(decide(gate.id));

      expect(denied).toMatchObject({ id: gate.id, status: "denied", effectRan: false });
      expect(await repository.getByTenantAndId("tenant-a", gate.id)).toEqual(denied);
      expect(notifier.notifyPolicyGate).toHaveBeenLastCalledWith(expect.objectContaining({ event: "denied" }));
      expect(logged.mock.calls.flat().join(" ")).toBe(
        `[policy-gates] gate ${gate.id} is recorded, but the policyGates.deny entry failed: MongoNetworkError`);
    });
  });

  describe("request resolution", () => {
    const resolvingSetup = (resolveRequest: Parameters<typeof createPolicyGateService>[5]) => {
      const repository = createInMemoryPolicyGateRepository();
      const actionLogs = createInMemoryAgentActionLogRepository();
      const service = createPolicyGateService(repository, actionLogs, vi.fn(), undefined, undefined,
        resolveRequest);
      return { repository, actionLogs, service };
    };
    const sowRequest = { tenantId: "tenant-a", actionType: "sow_send" as const,
      payload: { artifactId: "sow-1" }, projectId: "project-1", requestedBy: "operator", correlationId: "sow" };

    it("stores and logs the payload the resolver returns", async () => {
      const resolveRequest = vi.fn(async ({ payload }: { payload: Record<string, unknown> }) =>
        ({ ...payload, to: "owner@client.test" }));
      const { actionLogs, service } = resolvingSetup(resolveRequest);

      const gate = await service.request(sowRequest);

      expect(gate.payload).toEqual({ artifactId: "sow-1", to: "owner@client.test" });
      expect(resolveRequest).toHaveBeenCalledWith({ tenantId: "tenant-a", actionType: "sow_send",
        payload: { artifactId: "sow-1" }, projectId: "project-1" });
      expect((await actionLogs.listByCorrelationId("tenant-a", "sow"))[0]).toMatchObject({
        input: { payload: { artifactId: "sow-1", to: "owner@client.test" } } });
    });

    it("queues nothing when the resolver refuses", async () => {
      const { repository, actionLogs, service } = resolvingSetup(async () => {
        throw new InvalidPolicyGateRequestError("The Project's Client has no contact email");
      });

      await expect(service.request(sowRequest)).rejects.toThrow("The Project's Client has no contact email.");
      expect(await repository.listByTenant("tenant-a")).toEqual([]);
      expect(await actionLogs.listByCorrelationId("tenant-a", "sow")).toEqual([]);
    });

    it.each([
      { label: "a SOW send", actionType: "sow_send" as const, dryRun: undefined,
        payload: { artifactId: "sow-1", to: "someone@else.test", subject: "Not the SOW", body: "Other text" } },
      { label: "a Client email", actionType: "client_email" as const, dryRun: undefined,
        payload: { to: "lead@client.test", subject: "Kickoff", body: "Hello" } },
      { label: "a dry run", actionType: "client_email" as const, dryRun: true,
        payload: { to: "lead@example.test" } },
    ])("never stores a SOW snapshot marker that $label carried, with no resolver set", async ({ actionType, dryRun, payload }) => {
      const { repository, actionLogs, service } = resolvingSetup(undefined);

      const gate = await service.request({ tenantId: "tenant-a", actionType, dryRun,
        payload: { ...payload, sowSnapshot: 1 }, requestedBy: "operator", correlationId: "marker" });

      expect(gate.payload).toEqual(payload);
      expect((await repository.getByTenantAndId("tenant-a", gate.id))?.payload).toEqual(payload);
      expect((await actionLogs.listByCorrelationId("tenant-a", "marker"))[0]).toMatchObject({
        input: { payload }, output: { gate: { payload } } });
      expect(JSON.stringify(await actionLogs.listByCorrelationId("tenant-a", "marker"))).not.toContain("sowSnapshot");
    });

    it("hands the resolver the payload without the marker the request carried", async () => {
      const resolveRequest = vi.fn(async ({ payload }: { payload: Record<string, unknown> }) => payload);
      const { service } = resolvingSetup(resolveRequest);

      const gate = await service.request({ ...sowRequest, payload: { artifactId: "sow-1", sowSnapshot: 1 } });

      expect(resolveRequest).toHaveBeenCalledWith({ tenantId: "tenant-a", actionType: "sow_send",
        payload: { artifactId: "sow-1" }, projectId: "project-1" });
      expect(gate.payload).toEqual({ artifactId: "sow-1" });
    });

    it("treats a repeated request key as the same request with or without a carried marker", async () => {
      const { repository, service } = resolvingSetup(undefined);
      const keyed = { tenantId: "tenant-a", actionType: "client_email" as const, requestedBy: "operator",
        correlationId: "keyed", requestKey: "key-1" };

      const first = await service.request({ ...keyed, payload: { to: "lead@client.test" } });
      const second = await service.request({ ...keyed, payload: { to: "lead@client.test", sowSnapshot: 1 } });

      expect(second.id).toBe(first.id);
      expect(await repository.listByTenant("tenant-a")).toHaveLength(1);
    });

    it("does not resolve a dry run", async () => {
      const resolveRequest = vi.fn(async () => ({}));
      const { service } = resolvingSetup(resolveRequest);

      await service.request({ tenantId: "tenant-a", actionType: "client_email",
        payload: { to: "lead@example.test" }, requestedBy: "operator", correlationId: "dry", dryRun: true });

      expect(resolveRequest).not.toHaveBeenCalled();
    });
  });
});
