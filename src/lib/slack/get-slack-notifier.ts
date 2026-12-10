import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { readIntegration } from "@/lib/integrations/registry";
import { createSlackNotifier, type SlackNotifier } from "./notify";
import { createSlackHttpClient } from "./slack-http-client";

// Slack notices are a side-channel: without Slack there is nothing to post and nothing to log.
const disconnectedSlackNotifier: SlackNotifier = {
  notifyPolicyGate: async () => undefined,
  notifyBudgetAlert: async () => undefined,
  notifySyncFailure: async () => undefined,
};

/**
 * Posts notices to SLACK_CHANNEL (default #agencyos-ops) once SLACK_BOT_TOKEN
 * is set, and logs each attempt. Until then every notice is skipped.
 */
export const getSlackNotifier = (
  actionLogs: AgentActionLogRepository,
): SlackNotifier => {
  const slack = readIntegration("slack");
  if (!slack.configured) {
    return disconnectedSlackNotifier;
  }
  return createSlackNotifier({
    slack: createSlackHttpClient(slack.values),
    actionLogs,
    channel: slack.values.SLACK_CHANNEL,
  });
};
