import {
  notConfiguredError,
  readIntegration,
} from "@/lib/integrations/registry";
import type { GitHubClient } from "./github-client";
import { createGitHubHttpClient } from "./github-http-client";

const disconnectedGitHubClient: GitHubClient = {
  getDefaultBranch: async () => {
    throw notConfiguredError("github");
  },
  createBranch: async () => {
    throw notConfiguredError("github");
  },
  findPullRequest: async () => {
    throw notConfiguredError("github");
  },
  openPullRequest: async () => {
    throw notConfiguredError("github");
  },
};

/**
 * The GitHub REST adapter once AGENCYOS_GITHUB_TOKEN is set. Until then every
 * call fails with IntegrationNotConfiguredError and nothing leaves AgencyOS.
 */
export const getGitHubClient = (): GitHubClient => {
  const github = readIntegration("github");
  return github.configured
    ? createGitHubHttpClient(github.values)
    : disconnectedGitHubClient;
};

/** The factory keeps no client between calls, so there is nothing to reset. */
export const resetGitHubClientForTests = (): void => {};
