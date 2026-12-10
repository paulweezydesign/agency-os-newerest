import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { findIntegrationError } from "@/lib/integrations/errors";
import type { PolicyGate } from "@/lib/policy-gates/schemas";
import type { BudgetAlert } from "@/lib/projects/schemas";
import { SlackClientError, type SlackClient } from "./slack-client";

export type SyncFailureLog = {
  taskId?: string;
  outcome: "success" | "conflict" | "rejected-field" | "error";
  message: string;
  direction: "outbound" | "inbound";
  details?: unknown;
};

export type SlackNotifier = {
  notifyPolicyGate: (input: {
    tenantId: string;
    event: "requested" | "approved" | "denied";
    gate: PolicyGate;
    correlationId: string;
  }) => Promise<void>;
  notifyBudgetAlert: (input: {
    tenantId: string;
    alert: BudgetAlert;
    correlationId: string;
  }) => Promise<void>;
  notifySyncFailure: (input: {
    tenantId: string;
    tracker: "monday" | "linear";
    log: SyncFailureLog;
    correlationId: string;
  }) => Promise<void>;
};

const DEFAULT_CHANNEL = "#agencyos-ops";

// Notices are plain text, but Slack reads &, < and > as control characters
// (mentions such as <!channel>, links), so a tracker message could ping a channel:
// https://docs.slack.dev/messaging/formatting-message-text#escaping
const escapeSlackText = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const describeFailure = (error: unknown) => {
  const integrationError = findIntegrationError(error);
  return {
    error: error instanceof Error ? error.message : "Unknown Slack error",
    ...(integrationError ? { outcome: integrationError.outcome } : {}),
    ...(integrationError instanceof SlackClientError && integrationError.code
      ? { code: integrationError.code }
      : {}),
  };
};

/**
 * Fail-open: a Slack failure is written to the action log, and neither it nor
 * a failed log write is thrown.
 */
const safePost = async (input: {
  slack: SlackClient;
  actionLogs: AgentActionLogRepository;
  tenantId: string;
  correlationId: string;
  toolName: string;
  channel: string;
  text: string;
  metadata: Record<string, unknown>;
  projectId?: string;
  taskId?: string;
}): Promise<void> => {
  const text = escapeSlackText(input.text);
  let attempt: { output: unknown; status: "success" | "error" };
  try {
    attempt = {
      output: await input.slack.postMessage({
        channel: input.channel,
        text,
        metadata: input.metadata,
      }),
      status: "success",
    };
  } catch (error) {
    attempt = { output: describeFailure(error), status: "error" };
  }

  try {
    await input.actionLogs.append({
      tenantId: input.tenantId,
      agentName: "slack-notifier",
      toolName: input.toolName,
      input: {
        channel: input.channel,
        text,
        metadata: input.metadata,
      },
      output: attempt.output,
      status: attempt.status,
      correlationId: input.correlationId,
      projectId: input.projectId,
      taskId: input.taskId,
    });
  } catch (error) {
    // The operation that sent this notice has already happened, so a lost log
    // entry must not fail it. Only the error's class is logged: a database
    // error message can carry a host or connection string.
    console.error(
      `[slack-notifier] could not record ${input.toolName} (${attempt.status}): ${
        error instanceof Error ? error.name : "unknown error"
      }`,
    );
  }
};

export const createSlackNotifier = (deps: {
  slack: SlackClient;
  actionLogs: AgentActionLogRepository;
  channel?: string;
}): SlackNotifier => {
  const channel = deps.channel ?? DEFAULT_CHANNEL;

  return {
    notifyPolicyGate: async ({ tenantId, event, gate, correlationId }) => {
      await safePost({
        slack: deps.slack,
        actionLogs: deps.actionLogs,
        tenantId,
        correlationId,
        toolName: "slack.notifyPolicyGate",
        channel,
        text: `Policy gate ${event}: ${gate.actionType} (${gate.id})`,
        metadata: {
          event,
          gateId: gate.id,
          actionType: gate.actionType,
          status: gate.status,
        },
        projectId: gate.projectId,
      });
    },
    notifyBudgetAlert: async ({ tenantId, alert, correlationId }) => {
      await safePost({
        slack: deps.slack,
        actionLogs: deps.actionLogs,
        tenantId,
        correlationId,
        toolName: "slack.notifyBudgetAlert",
        channel,
        text: `Budget alert ${alert.threshold}% on project ${alert.projectId} (spend ${alert.spend}/${alert.budget})`,
        metadata: {
          projectId: alert.projectId,
          threshold: alert.threshold,
          spend: alert.spend,
          budget: alert.budget,
        },
        projectId: alert.projectId,
      });
    },
    notifySyncFailure: async ({
      tenantId,
      tracker,
      log,
      correlationId,
    }) => {
      await safePost({
        slack: deps.slack,
        actionLogs: deps.actionLogs,
        tenantId,
        correlationId,
        toolName: "slack.notifySyncFailure",
        channel,
        text: `${tracker} sync ${log.outcome}${log.taskId ? ` for task ${log.taskId}` : ""}: ${log.message}`,
        metadata: {
          tracker,
          taskId: log.taskId,
          outcome: log.outcome,
          direction: log.direction,
          message: log.message,
          details: log.details,
        },
        taskId: log.taskId,
      });
    },
  };
};
