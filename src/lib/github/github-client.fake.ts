import {
  GitHubClientError,
  type GitHubClient,
  type GitHubPullRequest,
} from "./github-client";

const requireRepo = (repo: string): void => {
  if (!repo.includes("/")) {
    throw new GitHubClientError(
      `Invalid GitHub repo binding "${repo}". Expected owner/name.`,
    );
  }
};

/** Test-only. Runtime code must never import this file. */
export const createInMemoryGitHubClient = ({
  defaultBranch = "main",
}: { defaultBranch?: string } = {}): GitHubClient & {
  branches: Set<string>;
  pullRequests: GitHubPullRequest[];
} => {
  const branches = new Set<string>();
  const pullRequests: GitHubPullRequest[] = [];
  let prSeq = 0;

  return {
    branches,
    pullRequests,
    getDefaultBranch: async (repo) => {
      requireRepo(repo);
      return defaultBranch;
    },
    createBranch: async ({ repo, branch, fromRef }) => {
      requireRepo(repo);

      const key = `${repo}:${branch}`;
      if (branches.has(key)) {
        throw new GitHubClientError(
          `Branch "${branch}" already exists on ${repo} (from ${fromRef}).`,
        );
      }

      branches.add(key);
      return { repo, branch };
    },
    // The fake closes and merges nothing, so a pull request it opened is still open.
    findPullRequest: async ({ repo, head, base }) => {
      requireRepo(repo);
      const pullRequest = pullRequests.findLast(
        (entry) =>
          entry.url.startsWith(`https://github.com/${repo}/pull/`) &&
          entry.head === head &&
          entry.base === base,
      );
      return pullRequest ? { ...pullRequest } : null;
    },
    openPullRequest: async ({ repo, title, body, head, base }) => {
      requireRepo(repo);

      const branchKey = `${repo}:${head}`;
      if (!branches.has(branchKey)) {
        throw new GitHubClientError(
          `Cannot open PR: branch "${head}" does not exist on ${repo}.`,
        );
      }

      prSeq += 1;
      const pullRequest: GitHubPullRequest = {
        number: prSeq,
        url: `https://github.com/${repo}/pull/${prSeq}`,
        head,
        base,
        title,
      };
      pullRequests.push(pullRequest);
      void body;
      return pullRequest;
    },
  };
};
