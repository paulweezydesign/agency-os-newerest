import {
  notConfiguredError,
  readIntegration,
} from "@/lib/integrations/registry";
import type { MondayClient } from "./monday-client";
import { createMondayHttpClient } from "./monday-http-client";

const disconnectedMondayClient: MondayClient = {
  readItem: async () => {
    throw notConfiguredError("monday");
  },
  createItem: async () => {
    throw notConfiguredError("monday");
  },
  updateItem: async () => {
    throw notConfiguredError("monday");
  },
};

/** The Monday.com GraphQL adapter, or null until MONDAY_API_TOKEN and MONDAY_BOARD_ID are set. */
export const getConnectedMondayClient = (): MondayClient | null => {
  const monday = readIntegration("monday");
  return monday.configured ? createMondayHttpClient(monday.values) : null;
};

/**
 * The Monday.com GraphQL adapter once MONDAY_API_TOKEN and MONDAY_BOARD_ID
 * are set. Until then every call fails with IntegrationNotConfiguredError and
 * nothing leaves AgencyOS.
 */
export const getMondayClient = (): MondayClient =>
  getConnectedMondayClient() ?? disconnectedMondayClient;
