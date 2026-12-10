import { afterEach, describe, expect, it, vi } from "vitest";
import { createMongooseChangeRequestRepository } from "./mongoose-change-request-repository";

const createMock = vi.fn();
const findMock = vi.fn();
const findOneMock = vi.fn();
const findOneAndUpdateMock = vi.fn();

vi.mock("./change-request-model", () => ({
  getChangeRequestModel: () => ({
    create: createMock,
    find: findMock,
    findOne: findOneMock,
    findOneAndUpdate: findOneAndUpdateMock,
  }),
}));

const id = "507f1f77bcf86cd799439011";
const storedDocument = {
  _id: { toString: () => id },
  tenantId: "tenant-a",
  projectId: "project-1",
  title: "Add a blog",
  scopeImpact: "One new section",
  timelineImpact: "One more week",
  budgetImpact: 1500,
  status: "approved",
  createdBy: "operator-1",
  createdByRole: "agency",
  agencyApprovedBy: null,
  clientApprovedBy: "client-1",
  createdAt: new Date("2026-12-10T09:00:00.000Z"),
  decidedAt: new Date("2026-12-10T09:30:00.000Z"),
};
const execResolving = (value: unknown) => ({
  exec: vi.fn().mockResolvedValue(value),
});

// What the queries send, checked here because the MongoDB suite is opt-in.
describe("Mongoose change request queries", () => {
  afterEach(() => {
    createMock.mockReset();
    findMock.mockReset();
    findOneMock.mockReset();
    findOneAndUpdateMock.mockReset();
  });

  it("stores the record as given and returns it without nulls", async () => {
    createMock.mockResolvedValue({
      ...storedDocument,
      status: "pending_client",
      clientApprovedBy: null,
      decidedAt: null,
    });
    const input = {
      tenantId: "tenant-a",
      projectId: "project-1",
      title: "Add a blog",
      scopeImpact: "One new section",
      timelineImpact: "One more week",
      budgetImpact: 1500,
      status: "pending_client" as const,
      createdBy: "operator-1",
      createdByRole: "agency" as const,
    };

    const created = await createMongooseChangeRequestRepository().create(input);

    expect(createMock).toHaveBeenCalledWith(input);
    expect(created).toStrictEqual({
      ...input,
      id,
      agencyApprovedBy: undefined,
      clientApprovedBy: undefined,
      createdAt: "2026-12-10T09:00:00.000Z",
      decidedAt: undefined,
    });
  });

  it("lists one Project within the Tenant, oldest first", async () => {
    const sortMock = vi.fn().mockReturnValue(execResolving([storedDocument]));
    findMock.mockReturnValue({ sort: sortMock });

    const listed = await createMongooseChangeRequestRepository().listByProject(
      "tenant-a",
      "project-1",
    );

    expect(findMock).toHaveBeenCalledWith({
      tenantId: "tenant-a",
      projectId: "project-1",
    });
    expect(sortMock).toHaveBeenCalledWith({ createdAt: 1, _id: 1 });
    expect(listed.map((item) => item.id)).toEqual([id]);
  });

  it("reads one record by id within the Tenant", async () => {
    findOneMock.mockReturnValue(execResolving(storedDocument));

    const found = await createMongooseChangeRequestRepository().getByTenantAndId(
      "tenant-a",
      id,
    );

    expect(findOneMock).toHaveBeenCalledWith({ _id: id, tenantId: "tenant-a" });
    expect(found).toEqual({
      id,
      tenantId: "tenant-a",
      projectId: "project-1",
      title: "Add a blog",
      scopeImpact: "One new section",
      timelineImpact: "One more week",
      budgetImpact: 1500,
      status: "approved",
      createdBy: "operator-1",
      createdByRole: "agency",
      clientApprovedBy: "client-1",
      createdAt: "2026-12-10T09:00:00.000Z",
      decidedAt: "2026-12-10T09:30:00.000Z",
    });
  });

  it("decides in one update filtered by Tenant, Project and expected status", async () => {
    findOneAndUpdateMock.mockReturnValue(execResolving(storedDocument));

    await createMongooseChangeRequestRepository().update(
      "tenant-a",
      id,
      { projectId: "project-1", status: ["pending_client"] },
      {
        status: "approved",
        clientApprovedBy: "client-1",
        decidedAt: "2026-12-10T09:30:00.000Z",
      },
    );

    expect(findOneAndUpdateMock).toHaveBeenCalledTimes(1);
    expect(findOneAndUpdateMock).toHaveBeenCalledWith(
      {
        _id: id,
        tenantId: "tenant-a",
        projectId: "project-1",
        status: { $in: ["pending_client"] },
      },
      {
        $set: {
          status: "approved",
          agencyApprovedBy: undefined,
          clientApprovedBy: "client-1",
          decidedAt: new Date("2026-12-10T09:30:00.000Z"),
        },
      },
      { returnDocument: "after", runValidators: true },
    );
  });

  it("answers null when the update matches nothing", async () => {
    findOneAndUpdateMock.mockReturnValue(execResolving(null));

    expect(
      await createMongooseChangeRequestRepository().update(
        "tenant-a",
        id,
        { projectId: "project-1", status: ["pending_client"] },
        { status: "approved", clientApprovedBy: "client-1" },
      ),
    ).toBeNull();
  });

  it("never sends a malformed id to the database", async () => {
    const repository = createMongooseChangeRequestRepository();

    expect(await repository.getByTenantAndId("tenant-a", "not-an-id")).toBeNull();
    expect(
      await repository.update(
        "tenant-a",
        "not-an-id",
        { projectId: "project-1", status: ["pending_client"] },
        { status: "approved" },
      ),
    ).toBeNull();
    expect(findOneMock).not.toHaveBeenCalled();
    expect(findOneAndUpdateMock).not.toHaveBeenCalled();
  });
});
