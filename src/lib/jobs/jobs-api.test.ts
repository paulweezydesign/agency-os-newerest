import { describe, expect, it, vi } from "vitest";
import type { AuthSession } from "@/lib/auth/session-context";
import { ProjectNotFoundError } from "@/lib/projects/project-service";
import { handleDecideJob, handleGetJob, handleListJobs, handleStartJob, jobsAccessError, JOB_KICKOFF_OFF } from "./jobs-api";
import { JobApprovalUnavailableError, JobConflictError, type KickoffService } from "./kickoff-service";
import type { Job } from "./schemas";

const TENANT = "tenant-synthetic";
const operator: AuthSession = { user: { id: "user-operator", role: "agent-operator", tenantId: TENANT } };

const job: Job = {
  id: "5f1f77bcf86cd799439011bb",
  tenantId: TENANT,
  projectId: "5f1f77bcf86cd799439011aa",
  description: "Five-page site",
  requestKey: null,
  state: "awaiting_approval",
  startedBy: "user-operator",
  runId: "run-synthetic",
  briefArtifactId: "brief-1",
  sowArtifactId: "sow-1",
  plannedTasks: null,
  taskIds: [],
  decision: null,
  error: null,
  createdAt: "2027-01-05T17:00:00.000Z",
  updatedAt: "2027-01-05T17:00:00.000Z",
};

const fakeService = (overrides: Partial<KickoffService> = {}) =>
  ({
    start: vi.fn(async () => ({ job, created: true })),
    get: vi.fn(async () => job),
    listByProject: vi.fn(async () => [job]),
    decide: vi.fn(async () => job),
    ...overrides,
  }) as unknown as KickoffService;

const withKickoffOn = async <T>(work: () => Promise<T>): Promise<T> => {
  vi.stubEnv("AGENCYOS_JOB_KICKOFF_ENABLED", "true");
  try {
    return await work();
  } finally {
    vi.unstubAllEnvs();
  }
};

describe("jobs API", () => {
  it("answers 404 for everyone while the kickoff is off, after the sign-in check", () => {
    expect(jobsAccessError(operator, {})).toEqual({ status: 404, body: { error: JOB_KICKOFF_OFF } });
    expect(jobsAccessError(null, {})).toMatchObject({ status: 401 });
    expect(jobsAccessError(operator, { AGENCYOS_JOB_KICKOFF_ENABLED: "true" })).toBeNull();
  });

  it("starts a Job in the operator's tenant, as the operator", async () => {
    const service = fakeService();
    const result = await withKickoffOn(() =>
      handleStartJob({ session: operator, service, projectId: job.projectId, body: { description: "Five-page site", tenantId: "tenant-other" } }),
    );

    expect(result).toEqual({ status: 201, body: job });
    expect(service.start).toHaveBeenCalledWith({
      tenantId: TENANT,
      projectId: job.projectId,
      actorId: "user-operator",
      input: { description: "Five-page site", tenantId: "tenant-other" },
    });
  });

  it("answers 200 with the first Job for a repeated request key", async () => {
    const service = fakeService({ start: vi.fn(async () => ({ job, created: false })) });
    const result = await withKickoffOn(() => handleStartJob({ session: operator, service, projectId: job.projectId, body: {} }));
    expect(result.status).toBe(200);
  });

  it("answers 404 for a Project the tenant doesn't have", async () => {
    const service = fakeService({ start: vi.fn(async () => { throw new ProjectNotFoundError(); }) });
    const result = await withKickoffOn(() => handleStartJob({ session: operator, service, projectId: job.projectId, body: {} }));
    expect(result).toEqual({ status: 404, body: { error: "Project not found" } });
  });

  it("lists and reads Jobs in the operator's tenant", async () => {
    const service = fakeService({ get: vi.fn(async () => null) });
    const list = await withKickoffOn(() => handleListJobs({ session: operator, service, projectId: job.projectId }));
    const missing = await withKickoffOn(() => handleGetJob({ session: operator, service, jobId: job.id }));

    expect(list).toEqual({ status: 200, body: [job] });
    expect(service.listByProject).toHaveBeenCalledWith(TENANT, job.projectId);
    expect(missing).toEqual({ status: 404, body: { error: "Job not found" } });
  });

  it("refuses a decision that isn't approve or deny", async () => {
    const service = fakeService();
    const result = await withKickoffOn(() => handleDecideJob({ session: operator, service, jobId: job.id, body: { decision: "maybe" } }));
    expect(result.status).toBe(400);
    expect(service.decide).not.toHaveBeenCalled();
  });

  it.each([
    ["the SOW isn't waiting", new JobConflictError("This Job isn't waiting for a decision.")],
    ["the run can't take it yet", new JobApprovalUnavailableError()],
  ])("answers 409 when %s", async (_why, error) => {
    const service = fakeService({ decide: vi.fn(async () => { throw error; }) });
    const result = await withKickoffOn(() => handleDecideJob({ session: operator, service, jobId: job.id, body: { decision: "approve" } }));
    expect(result).toEqual({ status: 409, body: { error: error.message } });
  });
});
