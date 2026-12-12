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
   * The open pull request from `head`, whatever branch it targets (a person
   * can retarget one, and a repository's default branch can change); the
   * latest when several are open. Null when none was ever opened from `head`.
   * With none open, refuses when the latest one was closed: unmerged, a
   * person turned that work down and only a person reopens it; merged, the
   * work already landed and AgencyOS opens one pull request per Task.
   */
  findPullRequest: (input: {
    repo: string;
    head: string;
  }) => Promise<GitHubPullRequest | null>;
  /**
   * Opens a pull request from `head` into `base`. The HTTP adapter makes the
   * same check as `findPullRequest` first: it returns the open pull request
   * from `head` that already exists, even into another base, and refuses when
   * the latest one was closed, merged or not.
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
