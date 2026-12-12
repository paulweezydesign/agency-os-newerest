import { afterEach, describe, expect, it, vi } from "vitest";
import { getClientPipelineRunModel } from "./workflow-model";
import { prepareClientPipelineWorkflow } from "./workflow-service";

vi.mock("@/lib/db/mongodb", () => ({ connectMongo: vi.fn(async () => undefined) }));
vi.mock("./workflow-model", () => ({ getClientPipelineRunModel: vi.fn() }));
// No Client, so preparation stops at its first read after the index build.
vi.mock("@/lib/clients/get-client-service", () => ({
  getClientService: async () => ({ get: async () => null }),
}));

const input = {
  tenantId: "tenant-stub",
  operatorId: "test-operator",
  runId: "run-stub",
  correlationId: "corr-stub",
  clientId: "0123456789abcdef01234567",
  leadScore: 50,
};

// Only what preparation touches before it reads the Client.
const stubModel = (init: () => Promise<unknown>, createIndexes: () => Promise<void>) => {
  const model = {
    init: vi.fn(init),
    createIndexes: vi.fn(createIndexes),
    findOne: vi.fn(() => ({ exec: async () => null })),
  };
  vi.mocked(getClientPipelineRunModel).mockReturnValue(
    model as unknown as ReturnType<typeof getClientPipelineRunModel>,
  );
  return model;
};

const clientNotFound = { name: "WorkflowRequestError", status: 404, message: "Client not found for tenant" };

describe("prepareClientPipelineWorkflow waits for the unique indexes", () => {
  afterEach(() => {
    vi.mocked(getClientPipelineRunModel).mockReset();
  });

  it("reads the run once init has built the indexes", async () => {
    const model = stubModel(async () => undefined, async () => undefined);

    await expect(prepareClientPipelineWorkflow(input)).rejects.toMatchObject(clientNotFound);
    expect(model.init).toHaveBeenCalledTimes(1);
    expect(model.createIndexes).not.toHaveBeenCalled();
    expect(model.findOne).toHaveBeenCalledWith({ tenantId: "tenant-stub", runId: "run-stub" });
  });

  it("builds the indexes again on the next run after a failed build, instead of refusing for good", async () => {
    // Mongoose keeps the first init() promise, a rejected one included.
    const cached = Promise.reject(new Error("index build failed"));
    cached.catch(() => undefined);
    const build = vi.fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("index build failed again"))
      .mockResolvedValue(undefined);
    const model = stubModel(() => cached, build);

    await expect(prepareClientPipelineWorkflow(input)).rejects.toThrow("index build failed again");
    expect(model.findOne).not.toHaveBeenCalled();

    await expect(prepareClientPipelineWorkflow(input)).rejects.toMatchObject(clientNotFound);
    expect(model.findOne).toHaveBeenCalledTimes(1);
  });
});
