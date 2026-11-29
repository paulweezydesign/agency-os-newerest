import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const run = (host: string | undefined, context: string | undefined, contextEndpoint?: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), "agencyos-docker-test-"));
  const log = path.join(dir, "calls");
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: dir + path.delimiter + (process.env.PATH ?? ""),
    MONGODB_TEST_URI: "mongodb://127.0.0.1:27027/agency_test", AGENCY30_MONGO_CONTAINER: "disposable",
    DOCKER_HOST: host, DOCKER_CONTEXT: context, DOCKER_TEST_LOG: log, DOCKER_TEST_ENDPOINT: contextEndpoint };
  for (const key of ["NODE_ENV", "CI", "VERCEL", "VERCEL_ENV", "VERCEL_URL", "NETLIFY", "RENDER", "AWS_LAMBDA_FUNCTION_NAME"]) {
    delete env[key];
  }
  try {
    writeFileSync(path.join(dir, "docker"), `#!/bin/sh
printf '%s\n' "$*" >> "$DOCKER_TEST_LOG"
if [ "$1" = context ]; then
  printf '[{"Endpoints":{"docker":{"Host":"%s"}}}]\n' "$DOCKER_TEST_ENDPOINT"
  exit 0
fi
exit 1
`, { mode: 0o700 });
    writeFileSync(log, "");
    const result = spawnSync(process.execPath, ["scripts/verify-integration-engine.mjs"], { env, encoding: "utf8", timeout: 4000 });
    return { status: result.status, stderr: result.stderr ?? "", calls: readFileSync(log, "utf8").trim().split("\n").filter(Boolean) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe.skipIf(process.platform === "win32")("standalone restart-wrapper Docker boundary", () => {
  it("rejects an explicit remote endpoint before any Docker inspect or restart", () => {
    expect(run("tcp://docker.example.test:2375", undefined)).toMatchObject({
      status: 1, calls: [], stderr: expect.stringContaining("local Docker socket"),
    });
  });
  it("rejects a remote context before inspecting a container", () => {
    expect(run(undefined, "remote", "ssh://docker.example.test")).toMatchObject({
      status: 1, calls: ["context inspect remote"], stderr: expect.stringContaining("local Docker socket"),
    });
  });
  it("pins the validated local context endpoint and then inspects", () => {
    expect(run("ssh://ignored.example.test", "local", "unix:///var/run/docker.sock")).toMatchObject({
      status: 1, calls: ["context inspect local", "--host unix:///var/run/docker.sock inspect disposable"],
      stderr: expect.stringContaining("Cannot inspect local test container"),
    });
  });
});
