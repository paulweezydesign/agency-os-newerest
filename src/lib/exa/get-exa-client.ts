import {
  notConfiguredError,
  readIntegration,
} from "@/lib/integrations/registry";
import type { ExaClient } from "./exa-client";
import { createExaHttpClient } from "./exa-http-client";

const disconnectedExaClient: ExaClient = {
  search: async () => {
    throw notConfiguredError("exa");
  },
};

/**
 * The Exa search adapter once EXA_API_KEY is set. Until then every search
 * fails with IntegrationNotConfiguredError and nothing leaves AgencyOS.
 */
export const getExaClient = (): ExaClient => {
  const exa = readIntegration("exa");
  return exa.configured
    ? createExaHttpClient(exa.values)
    : disconnectedExaClient;
};
