import type {
  IntegrationErrorDetails,
  IntegrationOutcome,
} from "@/lib/integrations/errors";
import {
  integrationRequest,
  readString,
  sanitizeProviderText,
  type IntegrationFetch,
  type IntegrationResponse,
} from "@/lib/integrations/http";
import type { IntegrationValues } from "@/lib/integrations/registry";
import {
  GitHubClientError,
  type GitHubClient,
  type GitHubPullRequest,
} from "./github-client";

export type GitHubHttpClientDeps = {
  fetch?: IntegrationFetch;
  sleep?: (ms: number) => Promise<void>;
};

type GitHubConfig = IntegrationValues<"github">;

// https://docs.github.com/en/rest/using-the-rest-api/getting-started-with-the-rest-api
const GITHUB_API_URL = "https://api.github.com";

// Unversioned requests fall back to 2022-11-28:
// https://docs.github.com/en/rest/about-the-rest-api/api-versions
const API_VERSION = "2026-03-10";

// GitHub rejects a request without a User-Agent:
// https://docs.github.com/en/rest/using-the-rest-api/getting-started-with-the-rest-api#user-agent
const USER_AGENT = "integration-http/1.0";

// A header field value (RFC 9110). fetch throws on a line break, and its error quotes the value.
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]+$/;

// The characters GitHub allows in an account or repository name.
const NAME_SEGMENT = /^[A-Za-z0-9_.-]+$/;

// A conservative subset of git-check-ref-format: no leading "." or "-", no "..", no ".lock" end.
const BRANCH_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const MAX_BRANCH_LENGTH = 255;

// Git reference objects carry a 40-character SHA:
// https://docs.github.com/en/rest/git/refs#get-a-reference
const SHA = /^[0-9a-f]{40}$/;

const TOKEN_HINT =
  "Check that AGENCYOS_GITHUB_TOKEN is a personal access token that has not expired or been revoked.";

type Repo = { label: string; owner: string; path: string };

const parseRepo = (repo: string): Repo => {
  const segments = repo.split("/");
  const valid =
    segments.length === 2 &&
    segments.every(
      (segment) =>
        segment !== "." && segment !== ".." && NAME_SEGMENT.test(segment),
    );
  if (!valid) {
    throw new GitHubClientError(
      `Invalid GitHub repo binding "${repo}". Expected owner/name.`,
    );
  }
  const [owner, name] = segments as [string, string];
  return {
    label: repo,
    owner,
    path: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
  };
};

const isBranchName = (branch: string): boolean =>
  branch.length <= MAX_BRANCH_LENGTH &&
  branch
    .split("/")
    .every(
      (segment) =>
        BRANCH_SEGMENT.test(segment) &&
        !segment.includes("..") &&
        !segment.endsWith(".") &&
        !segment.endsWith(".lock"),
    );

const requireBranchName = (branch: string, role: string): string => {
  if (!isBranchName(branch)) {
    throw new GitHubClientError(
      `The ${role} branch "${branch}" is not a branch name AgencyOS can use. Use letters, digits, ".", "_" and "-", with "/" between parts.`,
    );
  }
  return branch;
};

const requireText = (value: string, what: string): string => {
  if (!value.trim()) {
    throw new GitHubClientError(`A GitHub ${what} cannot be empty.`);
  }
  return value;
};

const requireBranchPair = (head: string, base: string): void => {
  requireBranchName(head, "head");
  requireBranchName(base, "base");
  if (head === base) {
    throw new GitHubClientError(
      `A pull request needs two different branches; head and base are both "${head}".`,
    );
  }
};

const refPath = (branch: string): string =>
  `heads/${branch.split("/").map(encodeURIComponent).join("/")}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readSha = (value: unknown, ...path: string[]): string | undefined => {
  const sha = readString(value, ...path);
  return sha !== undefined && SHA.test(sha) ? sha : undefined;
};

/** `message`, then each `errors[]` entry of GitHub's basic or validation error body. */
const explanationOf = (json: unknown): string | undefined => {
  const message = readString(json, "message")?.trim();
  const entries = isRecord(json) && Array.isArray(json.errors) ? json.errors : [];
  const details = entries
    .map((entry) =>
      typeof entry === "string"
        ? entry
        : readString(entry, "message") ??
          ["resource", "field", "code"]
            .map((key) => readString(entry, key))
            .filter(Boolean)
            .join(" "),
    )
    .filter((detail) => detail.trim().length > 0);
  const parts = [message, details.join("; ")].filter(Boolean);
  return parts.length > 0 ? parts.join(": ") : undefined;
};

// Provider text may already end a sentence, or end in the ellipsis of a cut-off explanation.
const sentence = (text: string): string =>
  /[.!?…]$/.test(text) ? text : `${text}.`;

type Refusals = {
  /** Added to a 404, which GitHub also answers for a private repository the token cannot see. */
  notFound?: string;
  /** The fine-grained repository permission the call needs. */
  permission?: string;
  repo?: string;
};

const pullRequestRefusals = (target: Repo): Refusals => ({
  permission: "Pull requests",
  repo: target.label,
  notFound: `Repository ${target.label} was not found, or AGENCYOS_GITHUB_TOKEN cannot see it.`,
});

const refusalHint = (
  status: number | undefined,
  rateLimited: boolean,
  refusals: Refusals,
  acceptedPermissions: string | undefined,
): string | undefined => {
  if (rateLimited) {
    return "GitHub's rate limit was reached. Try again later.";
  }
  if (status === undefined) {
    return undefined;
  }
  if (status >= 300 && status < 400 && refusals.repo) {
    return `GitHub redirected the request: repository "${refusals.repo}" may have been renamed or transferred. Bind its current owner/name.`;
  }
  if (status === 401) {
    return TOKEN_HINT;
  }
  if (status === 403 && refusals.permission && refusals.repo) {
    const listed = acceptedPermissions
      ? ` GitHub lists the permissions this call accepts as: ${acceptedPermissions}.`
      : "";
    return `AGENCYOS_GITHUB_TOKEN needs read and write access to "${refusals.permission}" on ${refusals.repo} (the repo scope for a classic token).${listed}`;
  }
  if (status === 404) {
    return refusals.notFound;
  }
  return undefined;
};

// A fine-grained token's missing permissions, as in "pull_requests=write,contents=read":
// https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api#resource-not-accessible
const ACCEPTED_PERMISSIONS = /^[a-z_]+=[a-z]+(\s*[,;]\s*[a-z_]+=[a-z]+)*$/;

const readAcceptedPermissions = (
  failed: IntegrationResponse,
): string | undefined => {
  const value = failed.headers.get("x-accepted-github-permissions")?.trim();
  return value && value.length <= 200 && ACCEPTED_PERMISSIONS.test(value)
    ? value
    : undefined;
};

type RateLimit = { resetsAt?: string };

// A primary limit is a 403 or 429 with x-ratelimit-remaining 0, to wait out until
// x-ratelimit-reset; a secondary limit is a 403 or 429 whose message says so:
// https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit
const readRateLimit = (
  failed: IntegrationResponse,
  explanation: string | undefined,
): RateLimit | undefined => {
  const exhausted = failed.headers.get("x-ratelimit-remaining") === "0";
  const limited =
    failed.status === 429 ||
    (failed.status === 403 &&
      (exhausted ||
        failed.headers.has("retry-after") ||
        /rate limit/i.test(explanation ?? "")));
  if (!limited) {
    return undefined;
  }
  const reset = Number(failed.headers.get("x-ratelimit-reset"));
  return exhausted && Number.isSafeInteger(reset) && reset > 0
    ? { resetsAt: new Date(reset * 1_000).toISOString() }
    : {};
};

// GitHub asks for at least a minute before retrying a rate-limited request
// that names no Retry-After:
// https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit
const retryPolicy = (
  details: IntegrationErrorDetails,
): IntegrationErrorDetails =>
  details.status === 429 && details.retryAfterSeconds === undefined
    ? { ...details, retryable: false }
    : details;

type GitHubCall = {
  method: "GET" | "POST";
  path: string;
  query?: Record<string, string>;
  body?: Record<string, unknown>;
  refusals: Refusals;
};

/** Reads are retried by integrationRequest; writes carry no idempotency key and are sent once. */
const githubRequest = async (
  token: string,
  deps: GitHubHttpClientDeps,
  call: GitHubCall,
): Promise<IntegrationResponse> => {
  const query = call.query ? `?${new URLSearchParams(call.query)}` : "";
  // describeFailure runs just before createError for every HTTP failure, but
  // not for a transport failure, so createError takes what it found and clears it.
  let limit: RateLimit | undefined;
  let accepted: string | undefined;

  return integrationRequest({
    service: "github",
    method: call.method,
    url: `${GITHUB_API_URL}${call.path}${query}`,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": API_VERSION,
      "user-agent": USER_AGENT,
      ...(call.body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: call.body === undefined ? undefined : JSON.stringify(call.body),
    secrets: [token],
    describeFailure: (failed) => {
      const explanation = explanationOf(failed.json);
      limit = readRateLimit(failed, explanation);
      accepted = readAcceptedPermissions(failed);
      return explanation;
    },
    createError: (message, details) => {
      const found = limit;
      const permissions = accepted;
      limit = undefined;
      accepted = undefined;
      const hint = refusalHint(
        details.status,
        found !== undefined,
        call.refusals,
        permissions,
      );
      const reset = found?.resetsAt ? ` The limit resets at ${found.resetsAt}.` : "";
      return new GitHubClientError(
        hint ? `${sentence(message)} ${hint}${reset}` : message,
        retryPolicy(details),
      );
    },
    fetch: deps.fetch,
    sleep: deps.sleep,
  });
};

const malformed = (
  what: string,
  response: IntegrationResponse,
  outcome: IntegrationOutcome,
): GitHubClientError =>
  new GitHubClientError(`GitHub answered without ${what}.`, {
    status: response.status,
    outcome,
  });

/** Maps a pull request object; null when it lacks a field the port needs. */
const toPullRequest = (json: unknown): GitHubPullRequest | null => {
  const number = isRecord(json) ? json.number : undefined;
  const url = readString(json, "html_url");
  const title = readString(json, "title");
  const head = readString(json, "head", "ref");
  const base = readString(json, "base", "ref");
  if (
    typeof number !== "number" ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    url === undefined ||
    !url.startsWith("https://github.com/") ||
    title === undefined ||
    head === undefined ||
    base === undefined
  ) {
    return null;
  }
  return { number, url, head, base, title };
};

type ListedPullRequest = GitHubPullRequest & { open: boolean; merged: boolean };

/**
 * Maps an entry of the pull request list; null when it lacks a field the
 * decision needs. A closed pull request was merged when `merged_at` is set:
 * https://docs.github.com/en/rest/pulls/pulls#list-pull-requests
 */
const toListedPullRequest = (json: unknown): ListedPullRequest | null => {
  const pullRequest = toPullRequest(json);
  const state = readString(json, "state");
  const mergedAt = isRecord(json) ? json.merged_at : undefined;
  if (
    pullRequest === null ||
    (state !== "open" && state !== "closed") ||
    (state === "closed" && mergedAt !== null && typeof mergedAt !== "string")
  ) {
    return null;
  }
  return {
    ...pullRequest,
    open: state === "open",
    merged: typeof mergedAt === "string",
  };
};

const withoutState = ({
  number,
  url,
  head,
  base,
  title,
}: ListedPullRequest): GitHubPullRequest => ({ number, url, head, base, title });

const readToken = (config: GitHubConfig): string => {
  const token = config.AGENCYOS_GITHUB_TOKEN;
  if (!HEADER_VALUE.test(token)) {
    throw new GitHubClientError(
      "AGENCYOS_GITHUB_TOKEN contains a line break or another character that cannot be sent in a request header. Paste the token again.",
    );
  }
  return token;
};

export const createGitHubHttpClient = (
  config: GitHubConfig,
  deps: GitHubHttpClientDeps = {},
): GitHubClient => {
  /** The commit a branch points at, or null when the branch does not exist. */
  const findBranchSha = async (
    token: string,
    repo: Repo,
    branch: string,
    refusals: Refusals,
  ): Promise<string | null> => {
    let response: IntegrationResponse;
    try {
      // https://docs.github.com/en/rest/git/refs#get-a-reference
      response = await githubRequest(token, deps, {
        method: "GET",
        path: `${repo.path}/git/ref/${refPath(branch)}`,
        refusals,
      });
    } catch (error) {
      if (error instanceof GitHubClientError && error.status === 404) {
        return null;
      }
      throw error;
    }

    const sha = readSha(response.json, "object", "sha");
    if (
      readString(response.json, "ref") !== `refs/heads/${branch}` ||
      readString(response.json, "object", "type") !== "commit" ||
      sha === undefined
    ) {
      throw malformed(
        `the commit of branch "${branch}" on ${repo.label}`,
        response,
        "not_performed",
      );
    }
    return sha;
  };

  const createEmptyCommit = async (
    token: string,
    repo: Repo,
    parentSha: string,
    message: string,
  ): Promise<string> => {
    const refusals = { permission: "Contents", repo: repo.label };

    // https://docs.github.com/en/rest/git/commits#get-a-commit-object
    const parent = await githubRequest(token, deps, {
      method: "GET",
      path: `${repo.path}/git/commits/${parentSha}`,
      refusals,
    });
    const tree = readSha(parent.json, "tree", "sha");
    if (tree === undefined) {
      throw malformed(
        `the tree of commit ${parentSha} on ${repo.label}`,
        parent,
        "not_performed",
      );
    }

    // The parent's own tree, so the commit changes no file:
    // https://docs.github.com/en/rest/git/commits#create-a-commit
    const created = await githubRequest(token, deps, {
      method: "POST",
      path: `${repo.path}/git/commits`,
      body: { message, tree, parents: [parentSha] },
      refusals,
    });
    const sha = readSha(created.json, "sha");
    if (sha === undefined) {
      throw malformed(
        `the SHA of the commit it created on ${repo.label}`,
        created,
        "unknown",
      );
    }
    return sha;
  };

  /**
   * The open pull request from `head`, or null when none was ever opened.
   * The latest closed one decides otherwise, merged or not.
   */
  const findOpenPullRequest = async (
    token: string,
    target: Repo,
    head: string,
  ): Promise<GitHubPullRequest | null> => {
    // Closed pull requests too, so one a person closed or merged is not opened
    // again. No `base` filter: a pull request can be retargeted, and the
    // default branch can change, after it was opened.
    // https://docs.github.com/en/rest/pulls/pulls#list-pull-requests
    const listed = await githubRequest(token, deps, {
      method: "GET",
      path: `${target.path}/pulls`,
      query: {
        state: "all",
        head: `${target.owner}:${head}`,
        per_page: "100",
      },
      refusals: pullRequestRefusals(target),
    });
    const entries = Array.isArray(listed.json)
      ? listed.json.map(toListedPullRequest)
      : [null];
    if (entries.some((pullRequest) => pullRequest === null)) {
      throw malformed(
        `a readable list of pull requests on ${target.label}`,
        listed,
        "not_performed",
      );
    }
    const previous = entries
      .filter(
        (pullRequest): pullRequest is ListedPullRequest =>
          pullRequest !== null && pullRequest.head === head,
      )
      .sort((a, b) => b.number - a.number);

    const open = previous.find((pullRequest) => pullRequest.open);
    if (open) {
      return withoutState(open);
    }
    const latest = previous[0];
    if (!latest) {
      return null;
    }
    // The pull request's own base, as GitHub reports it: it need not be the caller's.
    const base = sanitizeProviderText(latest.base, [token]);
    const from = `Pull request #${latest.number} from "${head}" into "${base}" on ${target.label}`;
    throw new GitHubClientError(
      latest.merged
        ? `${from} was merged, and AgencyOS opens one pull request per Task, so it will not open another: ${latest.url}`
        : `${from} was closed without being merged, so AgencyOS will not open another. A person with triage or write access to the repository can reopen it on GitHub: ${latest.url}`,
    );
  };

  return {
    getDefaultBranch: async (repo) => {
      const target = parseRepo(repo);
      const token = readToken(config);

      // `default_branch` is a required field; the call needs only the Metadata permission.
      // https://docs.github.com/en/rest/repos/repos#get-a-repository
      const response = await githubRequest(token, deps, {
        method: "GET",
        path: target.path,
        refusals: {
          repo: target.label,
          notFound: `Repository ${repo} was not found, or AGENCYOS_GITHUB_TOKEN cannot see it.`,
        },
      });
      const branch = readString(response.json, "default_branch");
      if (branch === undefined) {
        throw malformed(`the default branch of ${repo}`, response, "not_performed");
      }
      return requireBranchName(branch, "default");
    },

    createBranch: async ({ repo, branch, fromRef, initialCommitMessage }) => {
      const target = parseRepo(repo);
      requireBranchName(branch, "new");
      requireBranchName(fromRef, "starting");
      if (initialCommitMessage !== undefined) {
        requireText(initialCommitMessage, "commit message");
      }
      const token = readToken(config);
      const refusals = { permission: "Contents", repo: target.label };

      // Re-running after a partial failure keeps the branch made the first time.
      if ((await findBranchSha(token, target, branch, refusals)) !== null) {
        return { repo, branch };
      }

      const startSha = await findBranchSha(token, target, fromRef, refusals);
      if (startSha === null) {
        throw new GitHubClientError(
          `Branch "${fromRef}" was not found on ${repo}, or AGENCYOS_GITHUB_TOKEN cannot see that repository.`,
          { status: 404 },
        );
      }

      const sha =
        initialCommitMessage === undefined
          ? startSha
          : await createEmptyCommit(token, target, startSha, initialCommitMessage);

      // https://docs.github.com/en/rest/git/refs#create-a-reference
      const created = await githubRequest(token, deps, {
        method: "POST",
        path: `${target.path}/git/refs`,
        body: { ref: `refs/heads/${branch}`, sha },
        refusals,
      });
      if (
        readString(created.json, "ref") !== `refs/heads/${branch}` ||
        readSha(created.json, "object", "sha") !== sha
      ) {
        throw malformed(
          `the branch "${branch}" it created on ${repo}`,
          created,
          "unknown",
        );
      }
      return { repo, branch };
    },

    findPullRequest: async ({ repo, head }) => {
      const target = parseRepo(repo);
      requireBranchName(head, "head");
      const token = readToken(config);
      return findOpenPullRequest(token, target, head);
    },

    openPullRequest: async ({ repo, title, body, head, base }) => {
      const target = parseRepo(repo);
      requireBranchPair(head, base);
      requireText(title, "pull request title");
      const token = readToken(config);

      // The same check as findPullRequest, for callers that did not make it first.
      const existing = await findOpenPullRequest(token, target, head);
      if (existing) {
        return existing;
      }

      // https://docs.github.com/en/rest/pulls/pulls#create-a-pull-request
      const created = await githubRequest(token, deps, {
        method: "POST",
        path: `${target.path}/pulls`,
        body: { title, head, base, body },
        refusals: pullRequestRefusals(target),
      });
      const pullRequest = toPullRequest(created.json);
      if (
        pullRequest === null ||
        pullRequest.head !== head ||
        pullRequest.base !== base
      ) {
        throw malformed(
          `the number and link of the pull request it opened on ${repo}`,
          created,
          "unknown",
        );
      }
      return pullRequest;
    },
  };
};

/** Reads the account the token belongs to. Creates, sends and bills nothing. */
export const verifyGitHubConnection = async (
  config: GitHubConfig,
  deps: GitHubHttpClientDeps = {},
): Promise<{ account: string }> => {
  const token = readToken(config);

  // Works for classic and fine-grained personal access tokens without extra permissions:
  // https://docs.github.com/en/rest/users/users#get-the-authenticated-user
  const response = await githubRequest(token, deps, {
    method: "GET",
    path: "/user",
    refusals: {},
  });

  const account = readString(response.json, "login")?.trim();
  if (!account) {
    throw malformed("the login of the token's account", response, "not_performed");
  }
  return { account };
};
