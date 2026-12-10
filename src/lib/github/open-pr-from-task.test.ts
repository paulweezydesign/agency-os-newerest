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
  const pull = (number: number, head: string) => ({
    number,
    state: "open",
    html_url: `https://github.com/acme/site/pull/${number}`,
    title: "Add login page",
    head: { ref: head },
    base: { ref: "main" },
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

  it("creates the branch with an empty commit, then opens the pull request", async () => {
    const context = await bound();
    const branch = `agencyos/task-${context.task.id}`;

    const { scripted, result } = run(context, [
      { status: 404, json: { message: "Not Found" } },
      { status: 200, json: ref("main", MAIN_SHA) },
      { status: 200, json: { sha: MAIN_SHA, tree: { sha: TREE_SHA } } },
      { status: 201, json: { sha: COMMIT_SHA, tree: { sha: TREE_SHA } } },
      { status: 201, json: ref(branch, COMMIT_SHA) },
      { status: 200, json: [] },
      { status: 201, json: pull(12, branch) },
    ]);

    await expect(result).resolves.toEqual({
      branch,
      pullRequest: {
        number: 12,
        url: "https://github.com/acme/site/pull/12",
        head: branch,
        base: "main",
        title: "Add login page",
      },
      repo: "acme/site",
      taskId: context.task.id,
      projectId: context.project.id,
    });
    expect(
      scripted.requests.map((request) => `${request.method} ${request.url}`),
    ).toEqual([
      `GET ${API}/git/ref/heads/agencyos/task-${context.task.id}`,
      `GET ${API}/git/ref/heads/main`,
      `GET ${API}/git/commits/${MAIN_SHA}`,
      `POST ${API}/git/commits`,
      `POST ${API}/git/refs`,
      `GET ${API}/pulls?state=open&head=acme%3Aagencyos%2Ftask-${context.task.id}&base=main`,
      `POST ${API}/pulls`,
    ]);
    expect(scripted.requests[3]?.json).toEqual({
      message: `Start work on task ${context.task.id}\n\nThis commit changes no files; it lets the pull request open before any work lands.`,
      tree: TREE_SHA,
      parents: [MAIN_SHA],
    });
    expect(scripted.requests[6]?.json).toMatchObject({
      title: "Add login page",
      head: branch,
      base: "main",
    });
    expect(scripted.requests.some((request) => /merge/.test(request.url))).toBe(
      false,
    );
  });

  it("can run again after the pull request was lost: reuses the branch and finds the pull request", async () => {
    const context = await bound();
    const branch = `agencyos/task-${context.task.id}`;

    const first = run(context, [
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
      { status: 200, json: ref(branch, COMMIT_SHA) },
      { status: 200, json: [pull(12, branch)] },
    ]);
    await expect(second.result).resolves.toMatchObject({
      branch,
      pullRequest: { number: 12, url: "https://github.com/acme/site/pull/12" },
    });
    expect(second.scripted.requests.map((request) => request.method)).toEqual([
      "GET",
      "GET",
    ]);
  });

  it("can run again after GitHub refused the pull request: reuses the branch and opens it", async () => {
    const context = await bound();
    const branch = `agencyos/task-${context.task.id}`;

    const { scripted, result } = run(context, [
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
      "POST",
    ]);
  });
});
