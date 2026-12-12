import { describe, expect, it } from "vitest";
import { IntegrationError } from "@/lib/integrations/errors";
import { GitHubClientError, type GitHubClient } from "./github-client";
import { createInMemoryGitHubClient } from "./github-client.fake";

describe("createInMemoryGitHubClient", () => {
  it("creates a branch and opens a pull request without a merge method", async () => {
    const github = createInMemoryGitHubClient();

    await github.createBranch({
      repo: "acme/site",
      branch: "agencyos/task-abc",
      fromRef: "main",
    });

    const pullRequest = await github.openPullRequest({
      repo: "acme/site",
      title: "Add login",
      body: "From task",
      head: "agencyos/task-abc",
      base: "main",
    });

    expect(pullRequest).toMatchObject({
      number: 1,
      url: "https://github.com/acme/site/pull/1",
      head: "agencyos/task-abc",
      base: "main",
    });

    const client: GitHubClient = github;
    expect("merge" in client).toBe(false);
    expect("mergePullRequest" in client).toBe(false);
  });

  it("answers the default branch it was given", async () => {
    await expect(createInMemoryGitHubClient().getDefaultBranch("acme/site")).resolves.toBe("main");
    await expect(
      createInMemoryGitHubClient({ defaultBranch: "trunk" }).getDefaultBranch("acme/site"),
    ).resolves.toBe("trunk");
  });

  it("finds the pull request it opened from a head, whatever its base, and nothing else", async () => {
    const github = createInMemoryGitHubClient();
    const find = { repo: "acme/site", head: "agencyos/task-abc" };
    await expect(github.findPullRequest(find)).resolves.toBeNull();

    await github.createBranch({ repo: "acme/site", branch: find.head, fromRef: "main" });
    const opened = await github.openPullRequest({ ...find, base: "release", title: "Add login", body: "" });

    await expect(github.findPullRequest(find)).resolves.toEqual(opened);
    await expect(github.findPullRequest({ ...find, head: "agencyos/task-other" })).resolves.toBeNull();
    await expect(github.findPullRequest({ ...find, repo: "acme/other" })).resolves.toBeNull();
    await expect(github.findPullRequest({ ...find, repo: "acme" })).rejects.toThrow(
      'Invalid GitHub repo binding "acme". Expected owner/name.',
    );
  });

  it("surfaces an actionable error when opening a PR for a missing branch", async () => {
    const github = createInMemoryGitHubClient();

    await expect(
      github.openPullRequest({
        repo: "acme/site",
        title: "Missing branch",
        body: "",
        head: "does-not-exist",
        base: "main",
      }),
    ).rejects.toThrow(/branch "does-not-exist" does not exist/i);
  });
});

describe("GitHubClientError", () => {
  it("is an integration error of the GitHub service that keeps the old constructor", () => {
    const error = new GitHubClientError("Branch already exists");

    expect(error).toBeInstanceOf(IntegrationError);
    expect(error).toMatchObject({
      name: "GitHubClientError",
      message: "Branch already exists",
      service: "github",
      outcome: "not_performed",
      retryable: false,
    });
  });
});
