import {
  notConfiguredError,
  readIntegration,
} from "@/lib/integrations/registry";
import type { ResendClient } from "./resend-client";
import { createResendHttpClient } from "./resend-http-client";

const disconnectedResendClient: ResendClient = {
  sendEmail: async () => {
    throw notConfiguredError("resend");
  },
};

/**
 * The Resend adapter once RESEND_API_KEY and AGENCYOS_EMAIL_FROM are set.
 * Until then every send fails with IntegrationNotConfiguredError and nothing
 * leaves AgencyOS.
 */
export const getResendClient = (): ResendClient => {
  const resend = readIntegration("resend");
  return resend.configured
    ? createResendHttpClient(resend.values)
    : disconnectedResendClient;
};
