import { afterEach, describe, expect, it, vi } from "vitest";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";
import {
  createScriptedFetch,
  type ScriptedStep,
} from "@/lib/integrations/testing/scripted-fetch";
import { getGitHubClient } from "./get-github-client";
import { GitHubClientError } from "./github-client";
import {
  createGitHubHttpClient,
  verifyGitHubConnection,
} from "./github-http-client";

const TOKEN = "test-token";
const config = { AGENCYOS_GITHUB_TOKEN: TOKEN };
const API = "https://api.github.com/repos/acme/site";

const READ_HEADERS = {
  authorization: `Bearer ${TOKEN}`,
  accept: "application/vnd.github+json",
  "x-github-api-version": "2026-03-10",
  "user-agent": "integration-http/1.0",
};
const WRITE_HEADERS = { ...READ_HEADERS, "content-type": "application/json" };

// SHAs from the examples on the Git refs and Git commits reference pages.
const MAIN_SHA = "aa218f56b14c9653891f9e74264a383fa43fefbd";
const TREE_SHA = "827efc6d56897b048c772eb4087f854f46256132";
const EMPTY_COMMIT_SHA = "7638417db6d59f3c431d3e1f261cc637155684cd";

const BRANCH = "agencyos/task-abc";
const COMMIT_MESSAGE = "Start work on task abc";

// Modelled on the "git-ref" example of Get a reference / Create a reference.
const refBody = (branch: string, sha: string) => ({
  ref: `refs/heads/${branch}`,
  node_id: "MDM6UmVmcmVmcy9oZWFkcy9mZWF0dXJlQQ==",
  url: `${API}/git/refs/heads/${branch}`,
  object: { type: "commit", sha, url: `${API}/git/commits/${sha}` },
});

// Modelled on the "git-commit" example of Get a commit object / Create a commit.
const commitBody = (sha: string, message: string, parent: string) => ({
  sha,
  node_id: "MDY6Q29tbWl0NzYzODQxN2RiNmQ1OWYzYzQzMWQzZTFmMjYxY2M2MzcxNTU2ODRjZA==",
  url: `${API}/git/commits/${sha}`,
  author: { date: "2026-12-10T10:00:00Z", name: "Ops Bot", email: "ops@example.test" },
  committer: { date: "2026-12-10T10:00:00Z", name: "Ops Bot", email: "ops@example.test" },
  message,
  tree: { url: `${API}/git/trees/${TREE_SHA}`, sha: TREE_SHA },
  parents: [
    {
      url: `${API}/git/commits/${parent}`,
      sha: parent,
      html_url: `https://github.com/acme/site/commit/${parent}`,
    },
  ],
  verification: {
    verified: false,
    reason: "unsigned",
    signature: null,
    payload: null,
    verified_at: null,
  },
  html_url: `https://github.com/acme/site/commit/${sha}`,
});

// The fields of the "pull-request" example this adapter reads, plus neighbours.
const pullBody = (number: number, head = BRANCH, base = "main") => ({
  url: `${API}/pulls/${number}`,
  id: 1,
  node_id: "MDExOlB1bGxSZXF1ZXN0MQ==",
  html_url: `https://github.com/acme/site/pull/${number}`,
  number,
  state: "open",
  locked: false,
  title: "Add login page",
  body: "Opened from a task.",
  head: { label: `acme:${head}`, ref: head, sha: EMPTY_COMMIT_SHA },
  base: { label: `acme:${base}`, ref: base, sha: MAIN_SHA },
  draft: false,
  closed_at: null,
  merged_at: null,
});

// A person closed it; `merged_at` is set only when it was merged.
const closedPullBody = (number: number, mergedAt: string | null, base = "main") => ({
  ...pullBody(number, BRANCH, base),
  state: "closed",
  closed_at: "2026-12-09T16:00:00Z",
  merged_at: mergedAt,
});

const notFound = {
  status: 404,
  json: {
    message: "Not Found",
    documentation_url: "https://docs.github.com/rest/git/refs#get-a-reference",
    status: "404",
  },
};

const setup = (steps: ScriptedStep[]) => {
  const scripted = createScriptedFetch(steps);
  const waits: number[] = [];
  const deps = {
    fetch: scripted.fetch,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
  return { scripted, waits, deps, github: createGitHubHttpClient(config, deps) };
};

const capture = async (promise: Promise<unknown>): Promise<GitHubClientError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof GitHubClientError) return error;
    throw error;
  }
  throw new Error("Expected the GitHub call to fail");
};

const newBranchSteps: ScriptedStep[] = [
  notFound,
  { status: 200, json: refBody("main", MAIN_SHA) },
  { status: 200, json: commitBody(MAIN_SHA, "Initial commit", "0".repeat(40)) },
  { status: 201, json: commitBody(EMPTY_COMMIT_SHA, COMMIT_MESSAGE, MAIN_SHA) },
  { status: 201, json: refBody(BRANCH, EMPTY_COMMIT_SHA) },
];

const createBranch = (github: ReturnType<typeof createGitHubHttpClient>) =>
  github.createBranch({
    repo: "acme/site",
    branch: BRANCH,
    fromRef: "main",
    initialCommitMessage: COMMIT_MESSAGE,
  });

describe("GitHub HTTP client createBranch", () => {
  it("starts the branch with one empty commit on top of the base branch", async () => {
    const { scripted, github } = setup(newBranchSteps);

    await expect(createBranch(github)).resolves.toEqual({
      repo: "acme/site",
      branch: BRANCH,
    });

    expect(scripted.requests).toEqual([
      {
        url: `${API}/git/ref/heads/agencyos/task-abc`,
        method: "GET",
        headers: READ_HEADERS,
        body: undefined,
        json: undefined,
      },
      {
        url: `${API}/git/ref/heads/main`,
        method: "GET",
        headers: READ_HEADERS,
        body: undefined,
        json: undefined,
      },
      {
        url: `${API}/git/commits/${MAIN_SHA}`,
        method: "GET",
        headers: READ_HEADERS,
        body: undefined,
        json: undefined,
      },
      {
        url: `${API}/git/commits`,
        method: "POST",
        headers: WRITE_HEADERS,
        body: JSON.stringify({
          message: COMMIT_MESSAGE,
          tree: TREE_SHA,
          parents: [MAIN_SHA],
        }),
        json: { message: COMMIT_MESSAGE, tree: TREE_SHA, parents: [MAIN_SHA] },
      },
      {
        url: `${API}/git/refs`,
        method: "POST",
        headers: WRITE_HEADERS,
        body: JSON.stringify({
          ref: "refs/heads/agencyos/task-abc",
          sha: EMPTY_COMMIT_SHA,
        }),
        json: { ref: "refs/heads/agencyos/task-abc", sha: EMPTY_COMMIT_SHA },
      },
    ]);
  });

  it("points the branch at the base commit when no initial commit is asked for", async () => {
    const { scripted, github } = setup([
      notFound,
      { status: 200, json: refBody("develop", MAIN_SHA) },
      { status: 201, json: refBody("feature/login", MAIN_SHA) },
    ]);

    await github.createBranch({
      repo: "acme/site",
      branch: "feature/login",
      fromRef: "develop",
    });

    expect(scripted.requests.map((request) => request.url)).toEqual([
      `${API}/git/ref/heads/feature/login`,
      `${API}/git/ref/heads/develop`,
      `${API}/git/refs`,
    ]);
    expect(scripted.requests[2]?.json).toEqual({
      ref: "refs/heads/feature/login",
      sha: MAIN_SHA,
    });
  });

  it("keeps a branch that already exists and writes nothing", async () => {
    const { scripted, github } = setup([
      { status: 200, json: refBody(BRANCH, EMPTY_COMMIT_SHA) },
    ]);

    await expect(createBranch(github)).resolves.toEqual({
      repo: "acme/site",
      branch: BRANCH,
    });
    expect(scripted.requests).toHaveLength(1);
    expect(scripted.requests[0]?.method).toBe("GET");
  });

  it.each([
    "",
    "acme",
    "acme/",
    "/site",
    "acme/site/extra",
    "./site",
    "../site",
    "acme/.",
    "acme/..",
    "acme/si te",
    "acme/site?x=1",
    "acme/site#top",
    "acme%2Fsite/x",
    "api.github.com@evil/site",
  ])("refuses the repository binding %j before sending anything", async (repo) => {
    const { scripted, github } = setup([]);

    const error = await capture(
      github.createBranch({ repo, branch: BRANCH, fromRef: "main", initialCommitMessage: "x" }),
    );

    expect(error.message).toBe(
      `Invalid GitHub repo binding "${repo}". Expected owner/name.`,
    );
    expect(error.outcome).toBe("not_performed");
    expect(scripted.requests).toHaveLength(0);
  });

  it.each([
    "",
    "feature/",
    "/feature",
    "feature//login",
    ".hidden",
    "-flag",
    "a..b",
    "feature/../main",
    "feature.",
    "feature.lock",
    "has space",
    "query?x=1",
    "percent%2F",
    "x".repeat(256),
  ])("refuses the branch name %j before sending anything", async (branch) => {
    const { scripted, github } = setup([]);

    const error = await capture(
      github.createBranch({ repo: "acme/site", branch, fromRef: "main" }),
    );

    expect(error.message).toMatch(/is not a branch name AgencyOS can use/);
    expect(scripted.requests).toHaveLength(0);
  });

  it("refuses an unusable base branch name and an empty commit message", async () => {
    const { scripted, github } = setup([]);

    await expect(
      github.createBranch({ repo: "acme/site", branch: BRANCH, fromRef: "../main" }),
    ).rejects.toThrow('The starting branch "../main" is not a branch name');
    await expect(
      github.createBranch({
        repo: "acme/site",
        branch: BRANCH,
        fromRef: "main",
        initialCommitMessage: "  ",
      }),
    ).rejects.toThrow("A GitHub commit message cannot be empty.");
    expect(scripted.requests).toHaveLength(0);
  });

  it("says the base branch is missing and creates nothing", async () => {
    const { scripted, github } = setup([notFound, notFound]);

    const error = await capture(createBranch(github));

    expect(error.message).toBe(
      'Branch "main" was not found on acme/site, or AGENCYOS_GITHUB_TOKEN cannot see that repository.',
    );
    expect(error).toMatchObject({ status: 404, outcome: "not_performed" });
    expect(scripted.requests).toHaveLength(2);
  });

  it("passes on GitHub's explanation for an empty repository", async () => {
    const { github } = setup([
      notFound,
      {
        status: 409,
        json: {
          message: "Git Repository is empty.",
          documentation_url: "https://docs.github.com/rest/git/refs#get-a-reference",
          status: "409",
        },
      },
    ]);

    const error = await capture(createBranch(github));

    expect(error.message).toBe(
      "Pull requests (GitHub) request failed (409): Git Repository is empty.",
    );
    expect(error).toMatchObject({ status: 409, outcome: "not_performed", retryable: false });
  });

  it("reports a refused branch with the reasons from GitHub's validation errors, sent once", async () => {
    const { scripted, github } = setup([
      ...newBranchSteps.slice(0, 4),
      {
        status: 422,
        json: {
          message: "Validation Failed",
          errors: [{ resource: "Reference", code: "custom", message: "Reference already exists" }],
          documentation_url: "https://docs.github.com/rest/git/refs#create-a-reference",
        },
      },
    ]);

    const error = await capture(createBranch(github));

    expect(error.message).toBe(
      "Pull requests (GitHub) request failed (422): Validation Failed: Reference already exists",
    );
    expect(error).toMatchObject({
      name: "GitHubClientError",
      service: "github",
      status: 422,
      outcome: "not_performed",
      retryable: false,
    });
    expect(scripted.requests).toHaveLength(5);
  });

  it("names the field and code of a validation error that has no message", async () => {
    const { github } = setup([
      ...newBranchSteps.slice(0, 3),
      {
        status: 422,
        json: {
          message: "Validation Failed",
          errors: [{ resource: "Commit", field: "tree", code: "invalid" }],
          documentation_url: "https://docs.github.com/rest/git/commits#create-a-commit",
        },
      },
    ]);

    await expect(createBranch(github)).rejects.toThrow(
      "Pull requests (GitHub) request failed (422): Validation Failed: Commit tree invalid",
    );
  });

  it.each([
    { label: "a 503", step: { status: 503, text: "Service Unavailable" } },
    { label: "a dropped connection", step: new TypeError("fetch failed") },
  ])("sends the commit once and reports $label as unknown", async ({ step }) => {
    const { scripted, waits, github } = setup([...newBranchSteps.slice(0, 3), step]);

    const error = await capture(createBranch(github));

    expect(error.outcome).toBe("unknown");
    expect(scripted.requests.filter((request) => request.method === "POST")).toHaveLength(1);
    expect(scripted.requests).toHaveLength(4);
    expect(waits).toEqual([]);
  });

  it("sends the branch once and reports a 502 on it as unknown", async () => {
    const { scripted, github } = setup([
      ...newBranchSteps.slice(0, 4),
      { status: 502, text: "Bad Gateway" },
    ]);

    const error = await capture(createBranch(github));

    expect(error).toMatchObject({ status: 502, outcome: "unknown" });
    expect(scripted.requests).toHaveLength(5);
    expect(scripted.remaining()).toBe(0);
  });

  it("retries its reads through server errors and a dropped connection", async () => {
    const { scripted, waits, github } = setup([
      { status: 500, json: { message: "Server Error" } },
      notFound,
      new TypeError("fetch failed"),
      { status: 200, json: refBody("main", MAIN_SHA) },
      { status: 502, text: "Bad Gateway" },
      ...newBranchSteps.slice(2),
    ]);

    await expect(createBranch(github)).resolves.toEqual({
      repo: "acme/site",
      branch: BRANCH,
    });
    expect(scripted.requests).toHaveLength(8);
    expect(waits).toHaveLength(3);
  });

  it("treats a reference without a 40-character commit SHA as an error, not a guess", async () => {
    const { scripted, github } = setup([
      notFound,
      { status: 200, json: { ...refBody("main", MAIN_SHA), object: { type: "commit", sha: "abc" } } },
    ]);

    const error = await capture(createBranch(github));

    expect(error.message).toBe(
      'GitHub answered without the commit of branch "main" on acme/site.',
    );
    expect(error).toMatchObject({ status: 200, outcome: "not_performed" });
    expect(scripted.requests).toHaveLength(2);
  });

  it("does not take another reference for the one it asked about", async () => {
    const { github } = setup([
      { status: 200, json: refBody("agencyos/task-abcdef", EMPTY_COMMIT_SHA) },
    ]);

    await expect(createBranch(github)).rejects.toThrow(
      `GitHub answered without the commit of branch "${BRANCH}" on acme/site.`,
    );
  });

  it("refuses to build a commit when the base commit has no tree", async () => {
    const { scripted, github } = setup([
      ...newBranchSteps.slice(0, 2),
      { status: 200, json: { sha: MAIN_SHA, tree: {} } },
    ]);

    await expect(createBranch(github)).rejects.toThrow(
      `GitHub answered without the tree of commit ${MAIN_SHA} on acme/site.`,
    );
    expect(scripted.requests).toHaveLength(3);
  });

  it("reports a created commit without a SHA as unknown and creates no branch", async () => {
    const { scripted, github } = setup([
      ...newBranchSteps.slice(0, 3),
      { status: 201, json: { message: COMMIT_MESSAGE } },
    ]);

    const error = await capture(createBranch(github));

    expect(error).toMatchObject({ status: 201, outcome: "unknown" });
    expect(error.message).toBe(
      "GitHub answered without the SHA of the commit it created on acme/site.",
    );
    expect(scripted.requests).toHaveLength(4);
  });

  it("reports a created branch that points elsewhere as unknown", async () => {
    const { github } = setup([
      ...newBranchSteps.slice(0, 4),
      { status: 201, json: refBody(BRANCH, MAIN_SHA) },
    ]);

    const error = await capture(createBranch(github));

    expect(error).toMatchObject({ status: 201, outcome: "unknown" });
    expect(error.message).toBe(
      `GitHub answered without the branch "${BRANCH}" it created on acme/site.`,
    );
  });

  it("names the token problem on a 401 and the missing permission on a 403", async () => {
    const unauthorized = setup([
      {
        status: 401,
        json: { message: "Bad credentials", documentation_url: "https://docs.github.com/rest", status: "401" },
      },
    ]);
    await expect(createBranch(unauthorized.github)).rejects.toThrow(
      "Pull requests (GitHub) request failed (401): Bad credentials. Check that AGENCYOS_GITHUB_TOKEN is a personal access token that has not expired or been revoked.",
    );

    const forbidden = setup([
      ...newBranchSteps.slice(0, 3),
      {
        status: 403,
        json: {
          message: "Resource not accessible by personal access token",
          documentation_url: "https://docs.github.com/rest/git/commits#create-a-commit",
          status: "403",
        },
      },
    ]);
    const error = await capture(createBranch(forbidden.github));
    expect(error.message).toBe(
      'Pull requests (GitHub) request failed (403): Resource not accessible by personal access token. AGENCYOS_GITHUB_TOKEN needs read and write access to "Contents" on acme/site (the repo scope for a classic token).',
    );
    expect(error).toMatchObject({ status: 403, outcome: "not_performed", retryable: false });
  });

  it("adds the permissions GitHub names in X-Accepted-GitHub-Permissions to a 403", async () => {
    const forbidden = (value: string) =>
      setup([
        ...newBranchSteps.slice(0, 4),
        {
          status: 403,
          headers: { "x-accepted-github-permissions": value },
          json: { message: "Resource not accessible by personal access token" },
        },
      ]);

    const listed = forbidden("contents=write; contents=write,workflows=write");
    await expect(createBranch(listed.github)).rejects.toThrow(
      'AGENCYOS_GITHUB_TOKEN needs read and write access to "Contents" on acme/site (the repo scope for a classic token). GitHub lists the permissions this call accepts as: contents=write; contents=write,workflows=write.',
    );

    const unexpected = await capture(createBranch(forbidden("<script>contents=write").github));
    expect(unexpected.message).toBe(
      'Pull requests (GitHub) request failed (403): Resource not accessible by personal access token. AGENCYOS_GITHUB_TOKEN needs read and write access to "Contents" on acme/site (the repo scope for a classic token).',
    );
  });

  it("tells the operator to re-bind a repository that GitHub redirects", async () => {
    const { scripted, github } = setup([
      {
        status: 301,
        headers: { location: "https://api.github.com/repositories/1296269/git/ref/heads/x" },
        json: { message: "Moved Permanently", url: "https://api.github.com/repositories/1296269" },
      },
    ]);

    const error = await capture(createBranch(github));

    expect(error.message).toBe(
      'Pull requests (GitHub) request failed (301): Moved Permanently. GitHub redirected the request: repository "acme/site" may have been renamed or transferred. Bind its current owner/name.',
    );
    expect(error).toMatchObject({ status: 301, outcome: "not_performed", retryable: false });
    expect(scripted.requests).toHaveLength(1);
  });
});

describe("GitHub HTTP client openPullRequest", () => {
  const open = (github: ReturnType<typeof createGitHubHttpClient>) =>
    github.openPullRequest({
      repo: "acme/site",
      title: "Add login page",
      body: "Opened from a task.",
      head: BRANCH,
      base: "main",
    });

  it("looks for any pull request from the head, then opens one", async () => {
    const { scripted, github } = setup([
      { status: 200, json: [] },
      { status: 201, json: pullBody(1347) },
    ]);

    await expect(open(github)).resolves.toEqual({
      number: 1347,
      url: "https://github.com/acme/site/pull/1347",
      head: BRANCH,
      base: "main",
      title: "Add login page",
    });

    expect(scripted.requests).toEqual([
      {
        url: `${API}/pulls?state=all&head=acme%3Aagencyos%2Ftask-abc&per_page=100`,
        method: "GET",
        headers: READ_HEADERS,
        body: undefined,
        json: undefined,
      },
      {
        url: `${API}/pulls`,
        method: "POST",
        headers: WRITE_HEADERS,
        body: JSON.stringify({
          title: "Add login page",
          head: BRANCH,
          base: "main",
          body: "Opened from a task.",
        }),
        json: {
          title: "Add login page",
          head: BRANCH,
          base: "main",
          body: "Opened from a task.",
        },
      },
    ]);
  });

  it("returns the open pull request that already exists instead of opening another", async () => {
    const { scripted, github } = setup([{ status: 200, json: [pullBody(7)] }]);

    await expect(open(github)).resolves.toMatchObject({
      number: 7,
      url: "https://github.com/acme/site/pull/7",
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("refuses to open another when a person closed the last one without merging", async () => {
    const { scripted, github } = setup([
      { status: 200, json: [closedPullBody(7, null)] },
    ]);

    const error = await capture(open(github));

    expect(error.message).toBe(
      `Pull request #7 from "${BRANCH}" into "main" on acme/site was closed without being merged, so AgencyOS will not open another. A person with triage or write access to the repository can reopen it on GitHub: https://github.com/acme/site/pull/7`,
    );
    expect(error).toMatchObject({ outcome: "not_performed", retryable: false });
    expect(scripted.requests.map((request) => request.method)).toEqual(["GET"]);
  });

  it("refuses to open another after the last one was merged", async () => {
    const { scripted, github } = setup([
      { status: 200, json: [closedPullBody(7, "2026-12-09T16:00:00Z")] },
    ]);

    const error = await capture(open(github));

    expect(error.message).toBe(
      `Pull request #7 from "${BRANCH}" into "main" on acme/site was merged, and AgencyOS opens one pull request per Task, so it will not open another: https://github.com/acme/site/pull/7`,
    );
    expect(error).toMatchObject({ outcome: "not_performed", retryable: false });
    expect(scripted.requests.map((request) => request.method)).toEqual(["GET"]);
  });

  it("returns the open pull request even when older ones were closed", async () => {
    const { scripted, github } = setup([
      { status: 200, json: [closedPullBody(9, null), pullBody(4)] },
    ]);

    await expect(open(github)).resolves.toEqual({
      number: 4,
      url: "https://github.com/acme/site/pull/4",
      head: BRANCH,
      base: "main",
      title: "Add login page",
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("decides on the latest pull request: a merge after a closed one is refused as merged", async () => {
    const { scripted, github } = setup([
      {
        status: 200,
        json: [closedPullBody(5, null), closedPullBody(9, "2026-12-09T16:00:00Z")],
      },
    ]);

    const error = await capture(open(github));

    expect(error.message).toContain('Pull request #9 from "agencyos/task-abc" into "main" on acme/site was merged');
    expect(scripted.requests.map((request) => request.method)).toEqual(["GET"]);
  });

  it("decides on the latest pull request: a close after a merge is refused", async () => {
    const { scripted, github } = setup([
      {
        status: 200,
        json: [closedPullBody(9, null), closedPullBody(5, "2026-12-08T16:00:00Z")],
      },
    ]);

    const error = await capture(open(github));

    expect(error.message).toContain('Pull request #9 from "agencyos/task-abc" into "main"');
    expect(scripted.requests.map((request) => request.method)).toEqual(["GET"]);
  });

  it("treats a closed pull request without merged_at as an error and opens nothing", async () => {
    const { scripted, github } = setup([
      { status: 200, json: [{ ...closedPullBody(7, null), merged_at: undefined }] },
    ]);

    const error = await capture(open(github));

    expect(error.message).toBe(
      "GitHub answered without a readable list of pull requests on acme/site.",
    );
    expect(scripted.requests).toHaveLength(1);
  });

  it("does not take a listed pull request from another head for this one", async () => {
    const { scripted, github } = setup([
      { status: 200, json: [pullBody(7, "agencyos/task-other")] },
      { status: 201, json: pullBody(8) },
    ]);

    await expect(open(github)).resolves.toMatchObject({ number: 8 });
    expect(scripted.requests).toHaveLength(2);
  });

  it("returns the open pull request from the head even when it targets another base", async () => {
    const { scripted, github } = setup([
      { status: 200, json: [pullBody(7, BRANCH, "release")] },
    ]);

    await expect(open(github)).resolves.toEqual({
      number: 7,
      url: "https://github.com/acme/site/pull/7",
      head: BRANCH,
      base: "release",
      title: "Add login page",
    });
    expect(scripted.requests.map((request) => request.method)).toEqual(["GET"]);
  });

  it.each([
    {
      label: "closed without merging",
      mergedAt: null,
      refusal: `Pull request #7 from "${BRANCH}" into "develop" on acme/site was closed without being merged, so AgencyOS will not open another.`,
    },
    {
      label: "merged",
      mergedAt: "2026-12-09T16:00:00Z",
      refusal: `Pull request #7 from "${BRANCH}" into "develop" on acme/site was merged, and AgencyOS opens one pull request per Task, so it will not open another:`,
    },
  ])("refuses because of a pull request $label into another base, and names that base", async ({ mergedAt, refusal }) => {
    const { scripted, github } = setup([
      { status: 200, json: [closedPullBody(7, mergedAt, "develop")] },
    ]);

    const error = await capture(open(github));

    expect(error.message).toContain(refusal);
    expect(error).toMatchObject({ outcome: "not_performed", retryable: false });
    expect(scripted.requests.map((request) => request.method)).toEqual(["GET"]);
  });

  it("reports a created pull request into another base than it asked for as unknown", async () => {
    const { github } = setup([
      { status: 200, json: [] },
      { status: 201, json: pullBody(9, BRANCH, "develop") },
    ]);

    const error = await capture(open(github));

    expect(error).toMatchObject({ status: 201, outcome: "unknown" });
    expect(error.message).toBe(
      "GitHub answered without the number and link of the pull request it opened on acme/site.",
    );
  });

  it("refuses a pull request between a branch and itself, a missing title and a bad branch", async () => {
    const { scripted, github } = setup([]);

    await expect(
      github.openPullRequest({ repo: "acme/site", title: "T", body: "", head: "main", base: "main" }),
    ).rejects.toThrow('A pull request needs two different branches; head and base are both "main".');
    await expect(
      github.openPullRequest({ repo: "acme/site", title: " ", body: "", head: BRANCH, base: "main" }),
    ).rejects.toThrow("A GitHub pull request title cannot be empty.");
    await expect(
      github.openPullRequest({ repo: "acme/site", title: "T", body: "", head: "x&base=y", base: "main" }),
    ).rejects.toThrow('The head branch "x&base=y" is not a branch name');
    await expect(
      github.openPullRequest({ repo: "acme/..", title: "T", body: "", head: BRANCH, base: "main" }),
    ).rejects.toThrow('Invalid GitHub repo binding "acme/..". Expected owner/name.');
    expect(scripted.requests).toHaveLength(0);
  });

  it("passes on GitHub's reason when it refuses the pull request, sent once", async () => {
    const { scripted, github } = setup([
      { status: 200, json: [] },
      {
        status: 422,
        json: {
          message: "Validation Failed",
          errors: [
            {
              resource: "PullRequest",
              code: "custom",
              message: `No commits between main and ${BRANCH}`,
            },
          ],
          documentation_url: "https://docs.github.com/rest/pulls/pulls#create-a-pull-request",
          status: "422",
        },
      },
    ]);

    const error = await capture(open(github));

    expect(error.message).toBe(
      `Pull requests (GitHub) request failed (422): Validation Failed: No commits between main and ${BRANCH}`,
    );
    expect(error).toMatchObject({ status: 422, outcome: "not_performed", retryable: false });
    expect(scripted.requests).toHaveLength(2);
  });

  it.each([
    { label: "a 503", step: { status: 503, json: { message: "Service Unavailable" } } },
    { label: "a 500", step: { status: 500, text: "" } },
    { label: "a dropped connection", step: new TypeError("fetch failed") },
  ])("sends the pull request once and reports $label as unknown", async ({ step }) => {
    const { scripted, waits, github } = setup([{ status: 200, json: [] }, step]);

    const error = await capture(open(github));

    expect(error.outcome).toBe("unknown");
    expect(scripted.requests.filter((request) => request.method === "POST")).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it("reports a created pull request without a link as unknown", async () => {
    const { github } = setup([
      { status: 200, json: [] },
      { status: 201, json: { ...pullBody(9), html_url: undefined } },
    ]);

    const error = await capture(open(github));

    expect(error).toMatchObject({ status: 201, outcome: "unknown" });
    expect(error.message).toBe(
      "GitHub answered without the number and link of the pull request it opened on acme/site.",
    );
  });

  it.each([
    { label: "an object", json: { message: "ok" } },
    { label: "an unreadable entry", json: [{ number: "7" }] },
    {
      label: "an entry linking outside GitHub",
      json: [{ ...pullBody(7), html_url: "https://elsewhere.example.test/pull/7" }],
    },
  ])("treats a list that is $label as an error and opens nothing", async ({ json }) => {
    const { scripted, github } = setup([{ status: 200, json }]);

    const error = await capture(open(github));

    expect(error.message).toBe(
      "GitHub answered without a readable list of pull requests on acme/site.",
    );
    expect(error.outcome).toBe("not_performed");
    expect(scripted.requests).toHaveLength(1);
  });

  it("waits a short Retry-After on a rate-limited read, then asks again", async () => {
    const { scripted, waits, github } = setup([
      {
        status: 429,
        headers: { "retry-after": "1" },
        json: { message: "You have exceeded a secondary rate limit." },
      },
      { status: 200, json: [pullBody(7)] },
    ]);

    await expect(open(github)).resolves.toMatchObject({ number: 7 });
    expect(waits).toEqual([1_000]);
    expect(scripted.requests).toHaveLength(2);
  });

  it("does not retry a 429 without Retry-After and says when the limit resets", async () => {
    const { scripted, waits, github } = setup([
      {
        status: 429,
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1796900400" },
        json: { message: "API rate limit exceeded for user ID 1." },
      },
    ]);

    const error = await capture(open(github));

    expect(error.message).toBe(
      "Pull requests (GitHub) request failed (429): API rate limit exceeded for user ID 1. GitHub's rate limit was reached. Try again later. The limit resets at 2026-12-10T11:00:00.000Z.",
    );
    expect(error).toMatchObject({ status: 429, outcome: "not_performed", retryable: false });
    expect(waits).toEqual([]);
    expect(scripted.requests).toHaveLength(1);
  });

  it("calls a primary rate limit on a 403 a rate limit, not a permission problem", async () => {
    const { github } = setup([
      {
        status: 403,
        headers: { "x-ratelimit-remaining": "0" },
        json: { message: "API rate limit exceeded for user ID 1." },
      },
    ]);

    await expect(open(github)).rejects.toThrow(
      "Pull requests (GitHub) request failed (403): API rate limit exceeded for user ID 1. GitHub's rate limit was reached. Try again later.",
    );
  });

  it("calls a secondary rate limit on a 403 a rate limit when only GitHub's message says so", async () => {
    const { github } = setup([
      { status: 200, json: [] },
      {
        status: 403,
        headers: { "x-ratelimit-remaining": "4990", "x-ratelimit-reset": "1796900400" },
        json: { message: "You have exceeded a secondary rate limit. Please wait a few minutes before you try again." },
      },
    ]);

    const error = await capture(open(github));

    expect(error.message).toBe(
      "Pull requests (GitHub) request failed (403): You have exceeded a secondary rate limit. Please wait a few minutes before you try again. GitHub's rate limit was reached. Try again later.",
    );
    expect(error).toMatchObject({ status: 403, outcome: "not_performed", retryable: false });
  });

  it("does not blame the rate limit for a dropped connection after a rate-limited attempt", async () => {
    const { scripted, waits, github } = setup([
      {
        status: 429,
        headers: { "retry-after": "1", "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1796900400" },
        json: { message: "API rate limit exceeded for user ID 1." },
      },
      new TypeError("fetch failed"),
      new TypeError("fetch failed"),
    ]);

    const error = await capture(open(github));

    expect(error.message).toBe("Pull requests (GitHub) could not be reached");
    expect(error.outcome).toBe("not_performed");
    expect(waits).toHaveLength(2);
    expect(scripted.requests).toHaveLength(3);
  });

  it("says a 404 may be a repository the token cannot see", async () => {
    const { github } = setup([notFound]);

    await expect(open(github)).rejects.toThrow(
      "Pull requests (GitHub) request failed (404): Not Found. Repository acme/site was not found, or AGENCYOS_GITHUB_TOKEN cannot see it.",
    );
  });
});

describe("GitHub HTTP client findPullRequest", () => {
  const find = (github: ReturnType<typeof createGitHubHttpClient>) =>
    github.findPullRequest({ repo: "acme/site", head: BRANCH });

  it("returns the open pull request from the head with one GET", async () => {
    const { scripted, github } = setup([
      { status: 200, json: [closedPullBody(3, null), pullBody(7)] },
    ]);

    await expect(find(github)).resolves.toEqual({
      number: 7,
      url: "https://github.com/acme/site/pull/7",
      head: BRANCH,
      base: "main",
      title: "Add login page",
    });
    expect(scripted.requests).toEqual([
      {
        url: `${API}/pulls?state=all&head=acme%3Aagencyos%2Ftask-abc&per_page=100`,
        method: "GET",
        headers: READ_HEADERS,
        body: undefined,
        json: undefined,
      },
    ]);
  });

  it("returns null when no pull request was ever opened from the head", async () => {
    const { scripted, github } = setup([
      { status: 200, json: [] },
      {
        status: 200,
        json: [
          pullBody(7, "agencyos/task-other"),
          { ...closedPullBody(8, null), head: { ref: "agencyos/task-abcd" } },
        ],
      },
    ]);

    await expect(find(github)).resolves.toBeNull();
    // A pull request from another head is not this one, whatever GitHub listed.
    await expect(find(github)).resolves.toBeNull();
    expect(scripted.requests).toHaveLength(2);
  });

  it("returns the open pull request whatever branch it targets now", async () => {
    const { scripted, github } = setup([
      { status: 200, json: [closedPullBody(3, null), pullBody(7, BRANCH, "release")] },
    ]);

    await expect(find(github)).resolves.toEqual({
      number: 7,
      url: "https://github.com/acme/site/pull/7",
      head: BRANCH,
      base: "release",
      title: "Add login page",
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("returns the latest when several are open from the head", async () => {
    const { github } = setup([
      { status: 200, json: [pullBody(7), pullBody(9, BRANCH, "release"), closedPullBody(8, null)] },
    ]);

    await expect(find(github)).resolves.toMatchObject({ number: 9, base: "release" });
  });

  it.each([
    {
      label: "closed without merging",
      mergedAt: null,
      refusal: `Pull request #7 from "${BRANCH}" into "develop" on acme/site was closed without being merged, so AgencyOS will not open another. A person with triage or write access to the repository can reopen it on GitHub: https://github.com/acme/site/pull/7`,
    },
    {
      label: "merged",
      mergedAt: "2026-12-09T16:00:00Z",
      refusal: `Pull request #7 from "${BRANCH}" into "develop" on acme/site was merged, and AgencyOS opens one pull request per Task, so it will not open another: https://github.com/acme/site/pull/7`,
    },
  ])("refuses on a pull request $label into another base, and names that base", async ({ mergedAt, refusal }) => {
    const { github } = setup([
      { status: 200, json: [closedPullBody(7, mergedAt, "develop")] },
    ]);

    const error = await capture(find(github));

    expect(error.message).toBe(refusal);
    expect(error).toMatchObject({ outcome: "not_performed", retryable: false });
  });

  it("decides on the latest pull request across bases", async () => {
    const { github } = setup([
      {
        status: 200,
        json: [closedPullBody(5, "2026-12-08T16:00:00Z"), closedPullBody(9, null, "release")],
      },
    ]);

    const error = await capture(find(github));

    expect(error.message).toContain(
      `Pull request #9 from "${BRANCH}" into "release" on acme/site was closed without being merged`,
    );
  });

  it("names the base as GitHub reports it, on one line and without the token", async () => {
    const { github } = setup([
      { status: 200, json: [closedPullBody(7, null, `release\n${TOKEN}`)] },
    ]);

    const error = await capture(find(github));

    expect(error.message).toContain(`from "${BRANCH}" into "release [redacted]" on acme/site`);
    expect(error.message).not.toContain(TOKEN);
  });

  it("refuses when the latest pull request was closed without being merged", async () => {
    const { github } = setup([{ status: 200, json: [closedPullBody(7, null)] }]);

    const error = await capture(find(github));

    expect(error.message).toBe(
      `Pull request #7 from "${BRANCH}" into "main" on acme/site was closed without being merged, so AgencyOS will not open another. A person with triage or write access to the repository can reopen it on GitHub: https://github.com/acme/site/pull/7`,
    );
    expect(error).toMatchObject({ outcome: "not_performed", retryable: false });
  });

  it("refuses when the latest pull request was merged", async () => {
    const { github } = setup([
      { status: 200, json: [closedPullBody(4, null), closedPullBody(7, "2026-12-09T16:00:00Z")] },
    ]);

    const error = await capture(find(github));

    expect(error.message).toBe(
      `Pull request #7 from "${BRANCH}" into "main" on acme/site was merged, and AgencyOS opens one pull request per Task, so it will not open another: https://github.com/acme/site/pull/7`,
    );
    expect(error).toMatchObject({ outcome: "not_performed", retryable: false });
  });

  it("treats an unreadable list as an error, not as no pull request", async () => {
    const { github } = setup([{ status: 200, json: { message: "not a list" } }]);

    const error = await capture(find(github));

    expect(error.message).toBe("GitHub answered without a readable list of pull requests on acme/site.");
    expect(error.outcome).toBe("not_performed");
  });

  it("checks the binding and the head before asking GitHub", async () => {
    const { scripted, github } = setup([]);

    await expect(
      github.findPullRequest({ repo: "acme/site", head: "x&base=y" }),
    ).rejects.toThrow('The head branch "x&base=y" is not a branch name');
    await expect(
      github.findPullRequest({ repo: "acme/..", head: BRANCH }),
    ).rejects.toThrow('Invalid GitHub repo binding "acme/..". Expected owner/name.');
    expect(scripted.requests).toHaveLength(0);
  });

  it("says a 404 may be a repository the token cannot see", async () => {
    const { github } = setup([notFound]);

    const error = await capture(find(github));

    expect(error.message).toContain("Repository acme/site was not found, or AGENCYOS_GITHUB_TOKEN cannot see it.");
    expect(error.status).toBe(404);
  });
});

describe("GitHub HTTP client getDefaultBranch", () => {
  // Trimmed from the example response of Get a repository:
  // https://docs.github.com/en/rest/repos/repos#get-a-repository
  const repositoryBody = (defaultBranch: unknown) => ({
    id: 1296269,
    name: "site",
    full_name: "acme/site",
    private: false,
    url: API,
    default_branch: defaultBranch,
    visibility: "public",
  });

  it("reads the default branch with one GET of the repository", async () => {
    const { scripted, github } = setup([{ status: 200, json: repositoryBody("trunk") }]);

    await expect(github.getDefaultBranch("acme/site")).resolves.toBe("trunk");
    expect(scripted.requests).toEqual([
      { url: API, method: "GET", headers: READ_HEADERS, body: undefined, json: undefined },
    ]);
  });

  it("refuses a missing or unusable default branch instead of guessing main", async () => {
    const missing = setup([{ status: 200, json: repositoryBody(undefined) }]);
    const unusable = setup([{ status: 200, json: repositoryBody("../main") }]);

    await expect(missing.github.getDefaultBranch("acme/site")).rejects.toMatchObject({
      message: "GitHub answered without the default branch of acme/site.",
      outcome: "not_performed",
    });
    await expect(unusable.github.getDefaultBranch("acme/site")).rejects.toThrow(
      'The default branch "../main" is not a branch name AgencyOS can use.',
    );
  });

  it("says a 404 may be a repository the token cannot see, and checks the binding first", async () => {
    const { scripted, github } = setup([notFound]);

    await expect(github.getDefaultBranch("acme/site")).rejects.toThrow(
      "Pull requests (GitHub) request failed (404): Not Found. Repository acme/site was not found, or AGENCYOS_GITHUB_TOKEN cannot see it.",
    );
    await expect(github.getDefaultBranch("acme/..")).rejects.toThrow(
      'Invalid GitHub repo binding "acme/..". Expected owner/name.',
    );
    expect(scripted.requests).toHaveLength(1);
  });
});

describe("GitHub credentials in errors", () => {
  const LEAKY_TOKEN = "test-token-for-redaction";

  it.each<{ label: string; steps: ScriptedStep[] }>([
    {
      label: "a refusal that quotes the token",
      steps: [{ status: 401, json: { message: `Bad credentials for ${LEAKY_TOKEN}` } }],
    },
    {
      label: "a validation error that quotes the token",
      steps: [
        { status: 200, json: [] },
        {
          status: 422,
          json: { message: "Validation Failed", errors: [{ code: "custom", message: `token ${LEAKY_TOKEN}` }] },
        },
      ],
    },
    {
      label: "a transport failure that quotes the token",
      steps: [
        new TypeError(`connect failed with Bearer ${LEAKY_TOKEN}`),
        new TypeError(`connect failed with Bearer ${LEAKY_TOKEN}`),
        new TypeError(`connect failed with Bearer ${LEAKY_TOKEN}`),
      ],
    },
    {
      label: "a server error page that quotes the token",
      steps: [
        { status: 200, json: [] },
        { status: 500, text: `<html>Authorization: Bearer ${LEAKY_TOKEN}</html>` },
      ],
    },
  ])("never shows the token: $label", async ({ steps }) => {
    const scripted = createScriptedFetch(steps);
    const github = createGitHubHttpClient(
      { AGENCYOS_GITHUB_TOKEN: LEAKY_TOKEN },
      { fetch: scripted.fetch, sleep: async () => undefined },
    );

    const error = await capture(
      github.openPullRequest({ repo: "acme/site", title: "T", body: "", head: BRANCH, base: "main" }),
    );

    expect(error.message).not.toContain(LEAKY_TOKEN);
    expect(String(error.stack)).not.toContain(LEAKY_TOKEN);
    expect(scripted.requests[0]?.headers.authorization).toBe(`Bearer ${LEAKY_TOKEN}`);
  });

  it("refuses a token with a line break without sending it or quoting it", async () => {
    const scripted = createScriptedFetch([]);
    const github = createGitHubHttpClient(
      { AGENCYOS_GITHUB_TOKEN: "test-token\nX-Injected: 1" },
      { fetch: scripted.fetch },
    );

    const error = await capture(
      github.createBranch({ repo: "acme/site", branch: BRANCH, fromRef: "main" }),
    );

    expect(error.message).toBe(
      "AGENCYOS_GITHUB_TOKEN contains a line break or another character that cannot be sent in a request header. Paste the token again.",
    );
    expect(scripted.requests).toHaveLength(0);
  });
});

describe("verifyGitHubConnection", () => {
  // The public user response of Get the authenticated user, trimmed.
  const userBody = {
    login: "octocat",
    id: 1,
    node_id: "MDQ6VXNlcjE=",
    avatar_url: "https://github.com/images/error/octocat_happy.gif",
    url: "https://api.github.com/users/octocat",
    html_url: "https://github.com/octocat",
    type: "User",
    site_admin: false,
    name: "monalisa octocat",
  };

  it("reads the token's account with one GET /user and nothing else", async () => {
    const scripted = createScriptedFetch([{ status: 200, json: userBody }]);

    await expect(
      verifyGitHubConnection(config, { fetch: scripted.fetch }),
    ).resolves.toEqual({ account: "octocat" });
    expect(scripted.requests).toEqual([
      {
        url: "https://api.github.com/user",
        method: "GET",
        headers: READ_HEADERS,
        body: undefined,
        json: undefined,
      },
    ]);
  });

  it("explains a refused token", async () => {
    const scripted = createScriptedFetch([
      { status: 401, json: { message: "Bad credentials", status: "401" } },
    ]);

    const error = await capture(verifyGitHubConnection(config, { fetch: scripted.fetch }));

    expect(error.message).toBe(
      "Pull requests (GitHub) request failed (401): Bad credentials. Check that AGENCYOS_GITHUB_TOKEN is a personal access token that has not expired or been revoked.",
    );
    expect(error).toMatchObject({ status: 401, outcome: "not_performed" });
  });

  it("treats an answer without a login as an error", async () => {
    const scripted = createScriptedFetch([{ status: 200, json: { id: 1 } }]);

    await expect(
      verifyGitHubConnection(config, { fetch: scripted.fetch }),
    ).rejects.toThrow("GitHub answered without the login of the token's account.");
  });
});

describe("getGitHubClient", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("fails closed and sends nothing while GitHub is not connected", async () => {
    const scripted = createScriptedFetch([]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("AGENCYOS_GITHUB_TOKEN", "");
    const github = getGitHubClient();

    for (const attempt of [
      github.getDefaultBranch("acme/site"),
      github.createBranch({ repo: "acme/site", branch: BRANCH, fromRef: "main" }),
      github.findPullRequest({ repo: "acme/site", head: BRANCH }),
      github.openPullRequest({ repo: "acme/site", title: "T", body: "", head: BRANCH, base: "main" }),
    ]) {
      await expect(attempt).rejects.toBeInstanceOf(IntegrationNotConfiguredError);
      await expect(attempt).rejects.toMatchObject({
        service: "github",
        missing: ["AGENCYOS_GITHUB_TOKEN"],
        outcome: "not_performed",
        message:
          "Pull requests (GitHub) is not connected. Set AGENCYOS_GITHUB_TOKEN in the server environment.",
      });
    }
    expect(scripted.requests).toHaveLength(0);
  });

  it("returns the HTTP adapter once the token is set", async () => {
    const scripted = createScriptedFetch([{ status: 200, json: [pullBody(7)] }]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("AGENCYOS_GITHUB_TOKEN", TOKEN);

    await expect(
      getGitHubClient().openPullRequest({
        repo: "acme/site",
        title: "Add login page",
        body: "",
        head: BRANCH,
        base: "main",
      }),
    ).resolves.toMatchObject({ number: 7 });
    expect(scripted.requests).toHaveLength(1);
    expect(scripted.requests[0]).toMatchObject({
      method: "GET",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
  });
});
