import {
  IntegrationError,
  type IntegrationErrorDetails,
} from "@/lib/integrations/errors";

export type GitHubPullRequest = {
  number: number;
  url: string;
  head: string;
  base: string;
  title: string;
};

/**
 * Branches and pull requests on a bound repository. There is no merge
 * method: merging stays with people (ADR-0004).
 */
export type GitHubClient = {
  /** The repository's default branch, which new work starts from and targets. */
  getDefaultBranch: (repo: string) => Promise<string>;
  /**
   * Creates `branch` from the branch `fromRef`. With `initialCommitMessage`,
   * the branch starts with one empty commit on top of `fromRef`, so a pull
   * request can be opened from it before any work lands. The HTTP adapter
   * keeps a branch that already exists as it is.
   */
  createBranch: (input: {
    repo: string;
    branch: string;
    fromRef: string;
    initialCommitMessage?: string;
  }) => Promise<{ repo: string; branch: string }>;
  /**
   * Opens a pull request from `head` into `base`. The HTTP adapter returns
   * the open pull request from `head` into `base` when one already exists,
   * and refuses when the latest one was closed without being merged: a
   * person turned that work down, and only a person reopens it.
   */
  openPullRequest: (input: {
    repo: string;
    title: string;
    body: string;
    head: string;
    base: string;
  }) => Promise<GitHubPullRequest>;
};

export class GitHubClientError extends IntegrationError {
  constructor(message: string, details: IntegrationErrorDetails = {}) {
    super("github", message, details);
    this.name = "GitHubClientError";
  }
}
