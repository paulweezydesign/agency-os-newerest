import {
  notConfiguredError,
  readIntegration,
} from "@/lib/integrations/registry";
import type { LinearClient } from "./linear-client";
import { createLinearHttpClient } from "./linear-http-client";

const disconnectedLinearClient: LinearClient = {
  findUserId: async () => {
    throw notConfiguredError("linear");
  },
  createIssue: async () => {
    throw notConfiguredError("linear");
  },
  updateIssue: async () => {
    throw notConfiguredError("linear");
  },
};

/** The Linear GraphQL adapter, or null until LINEAR_API_KEY and LINEAR_TEAM_ID are set. */
export const getConnectedLinearClient = (): LinearClient | null => {
  const linear = readIntegration("linear");
  return linear.configured ? createLinearHttpClient(linear.values) : null;
};

/**
 * The Linear GraphQL adapter once LINEAR_API_KEY and LINEAR_TEAM_ID are set.
 * Until then every call fails with IntegrationNotConfiguredError and nothing
 * leaves AgencyOS. Each client looks the team's statuses up once, so take a
 * new one per unit of work rather than keeping one for the life of the server.
 */
export const getLinearClient = (): LinearClient =>
  getConnectedLinearClient() ?? disconnectedLinearClient;
