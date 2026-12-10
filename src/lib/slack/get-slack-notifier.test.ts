import { afterEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createScriptedFetch } from "@/lib/integrations/testing/scripted-fetch";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import type { BudgetAlert } from "@/lib/projects/schemas";
import { getSlackNotifier } from "./get-slack-notifier";

const TOKEN = "test-token";

const alert: BudgetAlert = {
  id: "a1",
  tenantId: "t1",
  projectId: "p1",
  threshold: 80,
  spend: 80,
  budget: 100,
  createdAt: "2026-12-10T00:00:00.000Z",
};

const posted = { ok: true, channel: "C123ABC456", ts: "1503435956.000247" };

const spiedActionLogs = () => {
  const actionLogs = createInMemoryAgentActionLogRepository();
  const append = vi.spyOn(actionLogs, "append");
  return { actionLogs, append };
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("getSlackNotifier", () => {
  it("skips every notice without a call or an action log while Slack is not connected", async () => {
    const scripted = createScriptedFetch([]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("SLACK_BOT_TOKEN", "");
    const { actionLogs, append } = spiedActionLogs();
    const notifier = getSlackNotifier(actionLogs);

    await expect(
      notifier.notifyBudgetAlert({ tenantId: "t1", alert, correlationId: "c1" }),
    ).resolves.toBeUndefined();
    await expect(
      notifier.notifySyncFailure({
        tenantId: "t1",
        tracker: "linear",
        correlationId: "c2",
        log: { outcome: "conflict", message: "status clash", direction: "inbound" },
      }),
    ).resolves.toBeUndefined();
    await expect(
      notifier.notifyPolicyGate({
        tenantId: "t1",
        event: "requested",
        correlationId: "c3",
        gate: {
          id: "g1",
          tenantId: "t1",
          actionType: "client_email",
          status: "pending",
          payload: {},
          requestedBy: "op",
          correlationId: "c3",
          effectRan: false,
          createdAt: "2026-12-10T00:00:00.000Z",
        },
      }),
    ).resolves.toBeUndefined();

    expect(scripted.requests).toHaveLength(0);
    expect(append).not.toHaveBeenCalled();
  });

  it("makes a budget alert cost no Slack call and no action log while Slack is not connected", async () => {
    const scripted = createScriptedFetch([]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("SLACK_BOT_TOKEN", "");
    const { actionLogs, append } = spiedActionLogs();
    const clients = createClientService(createInMemoryClientRepository());
    const client = await clients.create({ tenantId: "t1", name: "Acme" });
    const projects = createProjectService(
      createInMemoryProjectRepository(),
      clients,
      createInMemoryBudgetAlertRepository(),
      getSlackNotifier(actionLogs),
    );
    const project = await projects.create({
      tenantId: "t1",
      clientId: client.id,
      name: "P",
      budget: 100,
      timelineStart: "2026-01-01",
      timelineEnd: "2026-02-01",
    });

    const result = await projects.recordSpend({
      tenantId: "t1",
      projectId: project.id,
      amount: 80,
    });

    expect(result.alerts.map((created) => created.threshold)).toContain(80);
    expect(scripted.requests).toHaveLength(0);
    expect(append).not.toHaveBeenCalled();
  });

  it("posts to #agencyos-ops through the Slack API once connected, and logs the post", async () => {
    const scripted = createScriptedFetch([{ status: 200, json: posted }]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("SLACK_BOT_TOKEN", TOKEN);
    vi.stubEnv("SLACK_CHANNEL", "");
    const { actionLogs } = spiedActionLogs();

    await getSlackNotifier(actionLogs).notifyBudgetAlert({
      tenantId: "t1",
      alert,
      correlationId: "c1",
    });

    expect(scripted.requests).toEqual([
      {
        url: "https://slack.com/api/chat.postMessage",
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json; charset=utf-8",
        },
        body: JSON.stringify({
          channel: "#agencyos-ops",
          text: "Budget alert 80% on project p1 (spend 80/100)",
        }),
        json: {
          channel: "#agencyos-ops",
          text: "Budget alert 80% on project p1 (spend 80/100)",
        },
      },
    ]);
    const [log] = await actionLogs.listByCorrelationId("t1", "c1");
    expect(log).toMatchObject({
      agentName: "slack-notifier",
      toolName: "slack.notifyBudgetAlert",
      status: "success",
      output: { ok: true, ts: "1503435956.000247" },
      projectId: "p1",
      input: {
        channel: "#agencyos-ops",
        metadata: { projectId: "p1", threshold: 80, spend: 80, budget: 100 },
      },
    });
  });

  it("posts to SLACK_CHANNEL when it is set", async () => {
    const scripted = createScriptedFetch([{ status: 200, json: posted }]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("SLACK_BOT_TOKEN", TOKEN);
    vi.stubEnv("SLACK_CHANNEL", "C0123456789");
    const { actionLogs } = spiedActionLogs();

    await getSlackNotifier(actionLogs).notifyBudgetAlert({
      tenantId: "t1",
      alert,
      correlationId: "c1",
    });

    expect(scripted.requests[0]?.json).toMatchObject({ channel: "C0123456789" });
  });

  it("logs a Slack refusal without throwing and without the token", async () => {
    const scripted = createScriptedFetch([
      { status: 200, json: { ok: false, error: "channel_not_found" } },
    ]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("SLACK_BOT_TOKEN", TOKEN);
    const { actionLogs } = spiedActionLogs();

    await expect(
      getSlackNotifier(actionLogs).notifyBudgetAlert({
        tenantId: "t1",
        alert,
        correlationId: "c1",
      }),
    ).resolves.toBeUndefined();

    const logs = await actionLogs.listByCorrelationId("t1", "c1");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      status: "error",
      output: {
        error:
          "Slack refused chat.postMessage: channel_not_found. Check SLACK_CHANNEL, and invite the Slack app to that channel.",
        code: "channel_not_found",
        outcome: "not_performed",
      },
    });
    expect(JSON.stringify(logs)).not.toContain(TOKEN);
  });

  it("logs a lost post as unknown without throwing", async () => {
    const scripted = createScriptedFetch([new TypeError("fetch failed")]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("SLACK_BOT_TOKEN", TOKEN);
    const { actionLogs } = spiedActionLogs();

    await getSlackNotifier(actionLogs).notifyBudgetAlert({
      tenantId: "t1",
      alert,
      correlationId: "c1",
    });

    const [log] = await actionLogs.listByCorrelationId("t1", "c1");
    expect(log).toMatchObject({
      status: "error",
      output: { error: "Notifications (Slack) could not be reached", outcome: "unknown" },
    });
    expect(scripted.requests).toHaveLength(1);
  });
});
