import {
  notConfiguredError,
  readIntegration,
} from "@/lib/integrations/registry";
import type { FigmaClient } from "./figma-client";
import { createFigmaHttpClient } from "./figma-http-client";

const disconnectedFigmaClient: FigmaClient = {
  getFile: async () => {
    throw notConfiguredError("figma");
  },
};

/**
 * The Figma REST adapter once FIGMA_ACCESS_TOKEN is set. Until then every
 * call fails with IntegrationNotConfiguredError and nothing leaves AgencyOS.
 */
export const getFigmaClient = (): FigmaClient => {
  const figma = readIntegration("figma");
  return figma.configured
    ? createFigmaHttpClient(figma.values)
    : disconnectedFigmaClient;
};

/** The factory keeps no client between calls, so there is nothing to reset. */
export const resetFigmaClientForTests = (): void => {};
