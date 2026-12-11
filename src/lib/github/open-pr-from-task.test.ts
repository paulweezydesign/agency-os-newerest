import { afterEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { createTaskService } from "@/lib/tasks/task-service";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";
import {
  createScriptedFetch,
  type ScriptedStep,
} from "@/lib/integrations/testing/scripted-fetch";
import { getGitHubClient } from "./get-github-client";
import { GitHubClientError, type GitHubClient } from "./github-client";
import { createInMemoryGitHubClient } from "./github-client.fake";
import { createGitHubHttpClient } from "./github-http-client";
import { openPullRequestFromTask } from "./open-pr-from-task";

const setup = async () => {
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const actionLogs = createInMemoryAgentActionLogRepository();
  const tasks = createTaskService(
    createInMemoryTaskRepository(),
    projects,
    actionLogs,
  );
  const github = createInMemoryGitHubClient();
  const client = await clients.create({
    tenantId: "tenant-a",
    name: "Acme",
  });
  const project = await projects.create({
    tenantId: "tenant-a",
    clientId: client.id,
    name: "Site",
    budget: 1000,
    timelineStart: "2026-09-01",
    timelineEnd: "2026-10-01",
  });
  const task = await tasks.create({
    tenantId: "tenant-a",
    projectId: project.id,
    title: "Add login page",
    correlationId: "corr-setup",
    actorName: "operator",
  });

  return { projects, tasks, github, project, task };
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("openPullRequestFromTask", () => {
  it("creates a branch and opens a PR on the bound repo", async () => {
    const { projects, tasks, github, project, task } = await setup();
    await projects.bindGithubRepo({
      tenantId: "tenant-a",
      projectId: project.id,
      githubRepo: "acme/site",
    });

    const result = await openPullRequestFromTask({
      tenantId: "tenant-a",
      taskId: task.id,
      projects,
      tasks,
      github,
    });

    expect(result.pullRequest.url).toBe("https://github.com/acme/site/pull/1");
    expect(result.branch).toMatch(/^agencyos\/task-/);
    expect(github.pullRequests).toHaveLength(1);
  });

  it("fails with an actionable error when the project has no GitHub binding", async () => {
    const { projects, tasks, github, task } = await setup();

    await expect(
      openPullRequestFromTask({
        tenantId: "tenant-a",
        taskId: task.id,
        projects,
        tasks,
        github,
      }),
    ).rejects.toThrow(/not bound to a GitHub repo/i);
  });

  it("names the branch after the whole task id and starts it with an empty commit", async () => {
    const { projects, tasks, github, project, task } = await setup();
    await projects.bindGithubRepo({
      tenantId: "tenant-a",
      projectId: project.id,
      githubRepo: "acme/site",
    });
    const createBranch = vi.spyOn(github, "createBranch");

    const result = await openPullRequestFromTask({
      tenantId: "tenant-a",
      taskId: task.id,
      projects,
      tasks,
      github,
    });

    expect(result.branch).toBe(`agencyos/task-${task.id}`);
    expect(createBranch).toHaveBeenCalledWith({
      repo: "acme/site",
      branch: `agencyos/task-${task.id}`,
      fromRef: "main",
      initialCommitMessage: `Start work on task ${task.id}\n\nThis commit changes no files; it lets the pull request open before any work lands.`,
    });
  });

  it("starts the branch from the repository's default branch and opens the pull request into it", async () => {
    const { projects, tasks, project, task } = await setup();
    await projects.bindGithubRepo({
      tenantId: "tenant-a",
      projectId: project.id,
      githubRepo: "acme/site",
    });
    const github = createInMemoryGitHubClient({ defaultBranch: "trunk" });
    const createBranch = vi.spyOn(github, "createBranch");

    const result = await openPullRequestFromTask({
      tenantId: "tenant-a",
      taskId: task.id,
      projects,
      tasks,
      github,
    });

    expect(createBranch).toHaveBeenCalledWith(expect.objectContaining({ fromRef: "trunk" }));
    expect(result.pullRequest.base).toBe("trunk");
  });

  it("returns the Task's open pull request on a second run without touching the branch", async () => {
    const { projects, tasks, github, project, task } = await setup();
    await projects.bindGithubRepo({
      tenantId: "tenant-a",
      projectId: project.id,
      githubRepo: "acme/site",
    });
    const first = await openPullRequestFromTask({
      tenantId: "tenant-a",
      taskId: task.id,
      projects,
      tasks,
      github,
    });
    const createBranch = vi.spyOn(github, "createBranch");
    const openPullRequest = vi.spyOn(github, "openPullRequest");

    const second = await openPullRequestFromTask({
      tenantId: "tenant-a",
      taskId: task.id,
      projects,
      tasks,
      github,
    });

    expect(second).toEqual(first);
    expect(createBranch).not.toHaveBeenCalled();
    expect(openPullRequest).not.toHaveBeenCalled();
    expect(github.pullRequests).toHaveLength(1);
  });

  it("looks the Task's pull request up by its branch alone and returns it after the default branch changed", async () => {
    const { projects, tasks, github, project, task } = await setup();
    await projects.bindGithubRepo({
      tenantId: "tenant-a",
      projectId: project.id,
      githubRepo: "acme/site",
    });
    const run = (client: GitHubClient) =>
      openPullRequestFromTask({ tenantId: "tenant-a", taskId: task.id, projects, tasks, github: client });
    const first = await run(github);
    const findPullRequest = vi.spyOn(github, "findPullRequest");
    const createBranch = vi.spyOn(github, "createBranch");
    const openPullRequest = vi.spyOn(github, "openPullRequest");

    const second = await run({ ...github, getDefaultBranch: async () => "develop" });

    expect(findPullRequest).toHaveBeenCalledWith({
      repo: "acme/site",
      head: `agencyos/task-${task.id}`,
    });
    expect(second).toEqual(first);
    expect(second.pullRequest.base).toBe("main");
    expect(createBranch).not.toHaveBeenCalled();
    expect(openPullRequest).not.toHaveBeenCalled();
    expect(github.pullRequests).toHaveLength(1);
  });

  it("creates no branch when GitHub refuses another pull request for the Task", async () => {
    const { projects, tasks, github, project, task } = await setup();
    await projects.bindGithubRepo({
      tenantId: "tenant-a",
      projectId: project.id,
      githubRepo: "acme/site",
    });
    const refusal = new GitHubClientError("Pull request #7 was merged");
    vi.spyOn(github, "findPullRequest").mockRejectedValueOnce(refusal);
    const createBranch = vi.spyOn(github, "createBranch");
    const openPullRequest = vi.spyOn(github, "openPullRequest");

    await expect(
      openPullRequestFromTask({
        tenantId: "tenant-a",
        taskId: task.id,
        projects,
        tasks,
        github,
      }),
    ).rejects.toBe(refusal);
    expect(createBranch).not.toHaveBeenCalled();
    expect(openPullRequest).not.toHaveBeenCalled();
    expect(github.branches.size).toBe(0);
  });

  it("passes an integration failure on unchanged", async () => {
    const { projects, tasks, project, task } = await setup();
    await projects.bindGithubRepo({
      tenantId: "tenant-a",
      projectId: project.id,
      githubRepo: "acme/site",
    });
    vi.stubEnv("AGENCYOS_GITHUB_TOKEN", "");

    await expect(
      openPullRequestFromTask({
        tenantId: "tenant-a",
        taskId: task.id,
        projects,
        tasks,
        github: getGitHubClient(),
      }),
    ).rejects.toBeInstanceOf(IntegrationNotConfiguredError);
  });

  it("reports an unexpected failure as a GitHub error whose outcome is unknown", async () => {
    const { projects, tasks, project, task } = await setup();
    await projects.bindGithubRepo({
      tenantId: "tenant-a",
      projectId: project.id,
      githubRepo: "acme/site",
    });
    const broken: GitHubClient = {
      getDefaultBranch: async () => "main",
      findPullRequest: async () => null,
      createBranch: async (input) => ({ repo: input.repo, branch: input.branch }),
      openPullRequest: async () => {
        throw new TypeError("socket hang up");
      },
    };

    const attempt = openPullRequestFromTask({
      tenantId: "tenant-a",
      taskId: task.id,
      projects,
      tasks,
      github: broken,
    });

    await expect(attempt).rejects.toBeInstanceOf(GitHubClientError);
    await expect(attempt).rejects.toMatchObject({
      message: "socket hang up",
      outcome: "unknown",
    });
  });
});

describe("openPullRequestFromTask through the GitHub HTTP adapter", () => {
  const API = "https://api.github.com/repos/acme/site";
  const MAIN_SHA = "aa218f56b14c9653891f9e74264a383fa43fefbd";
  const TREE_SHA = "827efc6d56897b048c772eb4087f854f46256132";
  const COMMIT_SHA = "7638417db6d59f3c431d3e1f261cc637155684cd";

  const ref = (branch: string, sha: string) => ({
    ref: `refs/heads/${branch}`,
    object: { type: "commit", sha, url: `${API}/git/commits/${sha}` },
  });
  const pull = (number: number, head: string, base = "main") => ({
    number,
    state: "open",
    html_url: `https://github.com/acme/site/pull/${number}`,
    title: "Add login page",
    head: { ref: head },
    base: { ref: base },
  });
  // Trimmed from the example response of Get a repository:
  // https://docs.github.com/en/rest/repos/repos#get-a-repository
  const repository = (defaultBranch: string) => ({
    status: 200,
    json: { id: 1296269, name: "site", full_name: "acme/site", default_branch: defaultBranch },
  });

  const bound = async () => {
    const context = await setup();
    await context.projects.bindGithubRepo({
      tenantId: "tenant-a",
      projectId: context.project.id,
      githubRepo: "acme/site",
    });
    return context;
  };

  const run = (
    context: Awaited<ReturnType<typeof bound>>,
    steps: ScriptedStep[],
  ) => {
    const scripted = createScriptedFetch(steps);
    const github = createGitHubHttpClient(
      { AGENCYOS_GITHUB_TOKEN: "test-token" },
      { fetch: scripted.fetch, sleep: async () => undefined },
    );
    const result = openPullRequestFromTask({
      tenantId: "tenant-a",
      taskId: context.task.id,
      projects: context.projects,
      tasks: context.tasks,
      github,
    });
    return { scripted, result };
  };

  it("creates the branch from the default branch with an empty commit, then opens the pull request into it", async () => {
    const context = await bound();
    const branch = `agencyos/task-${context.task.id}`;

    const { scripted, result } = run(context, [
      repository("trunk"),
      { status: 200, json: [] },
      { status: 404, json: { message: "Not Found" } },
      { status: 200, json: ref("trunk", MAIN_SHA) },
      { status: 200, json: { sha: MAIN_SHA, tree: { sha: TREE_SHA } } },
      { status: 201, json: { sha: COMMIT_SHA, tree: { sha: TREE_SHA } } },
      { status: 201, json: ref(branch, COMMIT_SHA) },
      { status: 200, json: [] },
      { status: 201, json: pull(12, branch, "trunk") },
    ]);

    await expect(result).resolves.toEqual({
      branch,
      pullRequest: {
        number: 12,
        url: "https://github.com/acme/site/pull/12",
        head: branch,
        base: "trunk",
        title: "Add login page",
      },
      repo: "acme/site",
      taskId: context.task.id,
      projectId: context.project.id,
    });
    expect(
      scripted.requests.map((request) => `${request.method} ${request.url}`),
    ).toEqual([
      `GET ${API}`,
      `GET ${API}/pulls?state=all&head=acme%3Aagencyos%2Ftask-${context.task.id}&per_page=100`,
      `GET ${API}/git/ref/heads/agencyos/task-${context.task.id}`,
      `GET ${API}/git/ref/heads/trunk`,
      `GET ${API}/git/commits/${MAIN_SHA}`,
      `POST ${API}/git/commits`,
      `POST ${API}/git/refs`,
      `GET ${API}/pulls?state=all&head=acme%3Aagencyos%2Ftask-${context.task.id}&per_page=100`,
      `POST ${API}/pulls`,
    ]);
    expect(scripted.requests[5]?.json).toEqual({
      message: `Start work on task ${context.task.id}\n\nThis commit changes no files; it lets the pull request open before any work lands.`,
      tree: TREE_SHA,
      parents: [MAIN_SHA],
    });
    expect(scripted.requests[8]?.json).toMatchObject({
      title: "Add login page",
      head: branch,
      base: "trunk",
    });
    expect(scripted.requests.some((request) => /merge/.test(request.url))).toBe(
      false,
    );
  });

  it("can run again after the pull request was lost: finds the pull request without touching the branch", async () => {
    const context = await bound();
    const branch = `agencyos/task-${context.task.id}`;

    const first = run(context, [
      repository("main"),
      { status: 200, json: [] },
      { status: 404, json: { message: "Not Found" } },
      { status: 200, json: ref("main", MAIN_SHA) },
      { status: 200, json: { sha: MAIN_SHA, tree: { sha: TREE_SHA } } },
      { status: 201, json: { sha: COMMIT_SHA } },
      { status: 201, json: ref(branch, COMMIT_SHA) },
      { status: 200, json: [] },
      { status: 504, text: "Gateway Timeout" },
    ]);
    await expect(first.result).rejects.toMatchObject({
      name: "GitHubClientError",
      outcome: "unknown",
    });

    const second = run(context, [
      repository("main"),
      { status: 200, json: [pull(12, branch)] },
    ]);
    await expect(second.result).resolves.toMatchObject({
      branch,
      pullRequest: { number: 12, url: "https://github.com/acme/site/pull/12" },
    });
    expect(
      second.scripted.requests.map((request) => `${request.method} ${request.url}`),
    ).toEqual([
      `GET ${API}`,
      `GET ${API}/pulls?state=all&head=acme%3Aagencyos%2Ftask-${context.task.id}&per_page=100`,
    ]);
  });

  it("can run again after GitHub refused the pull request: reuses the branch and opens it", async () => {
    const context = await bound();
    const branch = `agencyos/task-${context.task.id}`;

    const { scripted, result } = run(context, [
      repository("main"),
      { status: 200, json: [] },
      { status: 200, json: ref(branch, COMMIT_SHA) },
      { status: 200, json: [] },
      { status: 201, json: pull(13, branch) },
    ]);

    await expect(result).resolves.toMatchObject({
      pullRequest: { number: 13 },
    });
    expect(scripted.requests.map((request) => request.method)).toEqual([
      "GET",
      "GET",
      "GET",
      "GET",
      "POST",
    ]);
  });

  it.each([
    {
      label: "a person closed it without merging",
      mergedAt: null,
      refusal: "was closed without being merged, so AgencyOS will not open another.",
    },
    {
      label: "it was merged and GitHub deleted its branch",
      mergedAt: "2026-12-09T16:00:00Z",
      refusal: "was merged, and AgencyOS opens one pull request per Task, so it will not open another:",
    },
  ])("neither recreates the branch nor opens the pull request again after $label", async ({ mergedAt, refusal }) => {
    const context = await bound();
    const branch = `agencyos/task-${context.task.id}`;

    const { scripted, result } = run(context, [
      repository("main"),
      { status: 200, json: [{ ...pull(12, branch), state: "closed", merged_at: mergedAt }] },
    ]);

    await expect(result).rejects.toMatchObject({
      name: "GitHubClientError",
      outcome: "not_performed",
      retryable: false,
      message: expect.stringContaining(refusal),
    });
    expect(
      scripted.requests.map((request) => `${request.method} ${request.url}`),
    ).toEqual([
      `GET ${API}`,
      `GET ${API}/pulls?state=all&head=acme%3Aagencyos%2Ftask-${context.task.id}&per_page=100`,
    ]);
  });

  it("returns the Task's open pull request as it is after a person retargeted it", async () => {
    const context = await bound();
    const branch = `agencyos/task-${context.task.id}`;

    const { scripted, result } = run(context, [
      repository("main"),
      { status: 200, json: [pull(12, branch, "release")] },
    ]);

    await expect(result).resolves.toEqual({
      branch,
      pullRequest: {
        number: 12,
        url: "https://github.com/acme/site/pull/12",
        head: branch,
        base: "release",
        title: "Add login page",
      },
      repo: "acme/site",
      taskId: context.task.id,
      projectId: context.project.id,
    });
    expect(
      scripted.requests.map((request) => `${request.method} ${request.url}`),
    ).toEqual([
      `GET ${API}`,
      `GET ${API}/pulls?state=all&head=acme%3Aagencyos%2Ftask-${context.task.id}&per_page=100`,
    ]);
  });

  it("refuses a Task whose pull request was merged into the former default branch, and recreates nothing", async () => {
    const context = await bound();
    const branch = `agencyos/task-${context.task.id}`;

    const { scripted, result } = run(context, [
      repository("develop"),
      {
        status: 200,
        json: [{ ...pull(12, branch, "main"), state: "closed", merged_at: "2026-12-09T16:00:00Z" }],
      },
    ]);

    await expect(result).rejects.toMatchObject({
      name: "GitHubClientError",
      outcome: "not_performed",
      retryable: false,
      message: `Pull request #12 from "${branch}" into "main" on acme/site was merged, and AgencyOS opens one pull request per Task, so it will not open another: https://github.com/acme/site/pull/12`,
    });
    // No git/refs and no POST /pulls: the branch GitHub deleted is not made again.
    expect(
      scripted.requests.map((request) => `${request.method} ${request.url}`),
    ).toEqual([
      `GET ${API}`,
      `GET ${API}/pulls?state=all&head=acme%3Aagencyos%2Ftask-${context.task.id}&per_page=100`,
    ]);
  });

  it("opens nothing when the repository cannot be read", async () => {
    const context = await bound();

    const { scripted, result } = run(context, [{ status: 404, json: { message: "Not Found" } }]);

    await expect(result).rejects.toMatchObject({
      name: "GitHubClientError",
      status: 404,
      outcome: "not_performed",
      message: expect.stringContaining("Repository acme/site was not found, or AGENCYOS_GITHUB_TOKEN cannot see it."),
    });
    expect(scripted.requests).toHaveLength(1);
  });
});
