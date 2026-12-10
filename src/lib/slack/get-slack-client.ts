import {
  notConfiguredError,
  readIntegration,
} from "@/lib/integrations/registry";
import type { SlackClient } from "./slack-client";
import { createSlackHttpClient } from "./slack-http-client";

const disconnectedSlackClient: SlackClient = {
  postMessage: async () => {
    throw notConfiguredError("slack");
  },
};

/**
 * The Slack Web API adapter once SLACK_BOT_TOKEN is set. Until then every
 * post fails with IntegrationNotConfiguredError and nothing leaves AgencyOS.
 * Notices should go through getSlackNotifier, which skips Slack instead.
 */
export const getSlackClient = (): SlackClient => {
  const slack = readIntegration("slack");
  return slack.configured
    ? createSlackHttpClient(slack.values)
    : disconnectedSlackClient;
};

/** The factory keeps no client between calls, so there is nothing to reset. */
export const resetSlackClientForTests = (): void => {};
