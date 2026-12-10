import { describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createSlackNotifier } from "./notify";
import { SlackClientError } from "./slack-client";
import { createInMemorySlackClient } from "./slack-client.fake";

describe("createSlackNotifier", () => {
  it("posts policy-gate notifications and logs success", async () => {
    const slack = createInMemorySlackClient();
    const actionLogs = createInMemoryAgentActionLogRepository();
    const notifier = createSlackNotifier({ slack, actionLogs });

    await notifier.notifyPolicyGate({
      tenantId: "t1",
      event: "requested",
      correlationId: "c1",
      gate: {
        id: "g1",
        tenantId: "t1",
        actionType: "client_email",
        status: "pending",
        payload: {},
        requestedBy: "op",
        correlationId: "c1",
        effectRan: false,
        createdAt: new Date().toISOString(),
      },
    });

    expect(slack.messages).toHaveLength(1);
    expect(slack.messages[0]?.text).toMatch(/requested/);
    const logs = await actionLogs.listByCorrelationId("t1", "c1");
    expect(logs[0]?.status).toBe("success");
  });

  it("logs Slack failures without throwing", async () => {
    const slack = createInMemorySlackClient();
    slack.failNext("down");
    const actionLogs = createInMemoryAgentActionLogRepository();
    const notifier = createSlackNotifier({ slack, actionLogs });

    await expect(
      notifier.notifyBudgetAlert({
        tenantId: "t1",
        correlationId: "c2",
        alert: {
          id: "a1",
          tenantId: "t1",
          projectId: "p1",
          threshold: 80,
          spend: 80,
          budget: 100,
          createdAt: new Date().toISOString(),
        },
      }),
    ).resolves.toBeUndefined();

    const logs = await actionLogs.listByCorrelationId("t1", "c2");
    expect(logs[0]?.status).toBe("error");
    expect(slack.messages).toHaveLength(0);
  });

  it("notifies sync failures", async () => {
    const slack = createInMemorySlackClient();
    const actionLogs = createInMemoryAgentActionLogRepository();
    const notifier = createSlackNotifier({ slack, actionLogs });

    await notifier.notifySyncFailure({
      tenantId: "t1",
      tracker: "monday",
      correlationId: "c3",
      log: {
        taskId: "task-1",
        outcome: "conflict",
        message: "assignee mismatch",
        direction: "inbound",
      },
    });

    expect(slack.messages[0]?.text).toMatch(/monday sync conflict/);
  });
  it("escapes Slack's control characters so a tracker message cannot mention a channel", async () => {
    const slack = createInMemorySlackClient();
    const actionLogs = createInMemoryAgentActionLogRepository();
    const notifier = createSlackNotifier({ slack, actionLogs });

    await notifier.notifySyncFailure({
      tenantId: "t1",
      tracker: "linear",
      correlationId: "c4",
      log: {
        outcome: "conflict",
        message: "<!channel> R&D <https://example.test|click>",
        direction: "inbound",
      },
    });

    expect(slack.messages[0]?.text).toBe(
      "linear sync conflict: &lt;!channel&gt; R&amp;D &lt;https://example.test|click&gt;",
    );
    const logs = await actionLogs.listByCorrelationId("t1", "c4");
    expect(logs[0]?.input).toMatchObject({ text: slack.messages[0]?.text });
  });

  it("records the Slack error code and outcome of a failed post", async () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    const notifier = createSlackNotifier({
      slack: {
        postMessage: async () => {
          throw new SlackClientError("Slack refused chat.postMessage: is_archived.", {
            code: "is_archived",
          });
        },
      },
      actionLogs,
    });

    await notifier.notifyBudgetAlert({
      tenantId: "t1",
      correlationId: "c5",
      alert: {
        id: "a1",
        tenantId: "t1",
        projectId: "p1",
        threshold: 80,
        spend: 80,
        budget: 100,
        createdAt: new Date().toISOString(),
      },
    });

    const logs = await actionLogs.listByCorrelationId("t1", "c5");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      status: "error",
      output: {
        error: "Slack refused chat.postMessage: is_archived.",
        code: "is_archived",
        outcome: "not_performed",
      },
    });
  });

  it("does not fail the notice, or record a sent post as a Slack failure, when the log write fails", async () => {
    const slack = createInMemorySlackClient();
    const actionLogs = createInMemoryAgentActionLogRepository();
    const append = vi
      .spyOn(actionLogs, "append")
      .mockRejectedValueOnce(new Error("database unavailable at db.internal.test"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const notifier = createSlackNotifier({ slack, actionLogs });

    try {
      await expect(
        notifier.notifyBudgetAlert({
          tenantId: "t1",
          correlationId: "c6",
          alert: {
            id: "a1",
            tenantId: "t1",
            projectId: "p1",
            threshold: 80,
            spend: 80,
            budget: 100,
            createdAt: new Date().toISOString(),
          },
        }),
      ).resolves.toBeUndefined();

      expect(slack.messages).toHaveLength(1);
      expect(append).toHaveBeenCalledTimes(1);
      expect(append.mock.calls[0]?.[0]).toMatchObject({ status: "success" });
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(consoleError).toHaveBeenCalledWith(
        "[slack-notifier] could not record slack.notifyBudgetAlert (success): Error",
      );
    } finally {
      consoleError.mockRestore();
    }
  });
});
