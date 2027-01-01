import { describe, expect, it } from "vitest";
import {
  WORKER_JOB_KINDS,
  enqueueWorkerJobInputSchema,
  workerJobPayloadSchemas,
  workerJobRequestSchema,
  workerJobResultSchemas,
} from "./worker-jobs";

describe("worker job contracts", () => {
  it("gives every kind a payload schema, a result schema and a request variant", () => {
    const requestKinds = workerJobRequestSchema.options.map((option) => option.shape.kind.value);
    expect([...requestKinds].sort()).toEqual([...WORKER_JOB_KINDS].sort());
    expect(Object.keys(workerJobResultSchemas).sort()).toEqual(Object.keys(workerJobPayloadSchemas).sort());
  });

  it("accepts a request whose payload matches its kind and applies the default attempts", () => {
    const parsed = enqueueWorkerJobInputSchema.parse({
      tenantId: "tenant-a",
      kind: "diagnostics.echo",
      payload: { message: "  hello  " },
    });
    expect(parsed).toEqual({
      tenantId: "tenant-a",
      kind: "diagnostics.echo",
      payload: { message: "hello" },
      maxAttempts: 3,
    });
  });

  it("refuses a payload that does not match its kind", () => {
    const parsed = enqueueWorkerJobInputSchema.safeParse({
      tenantId: "tenant-a",
      kind: "diagnostics.echo",
      payload: { text: "hello" },
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(["payload", "message"]);
  });

  it("refuses an unknown kind", () => {
    expect(
      enqueueWorkerJobInputSchema.safeParse({ tenantId: "tenant-a", kind: "deploy.production", payload: {} }).success,
    ).toBe(false);
  });

  it("bounds maxAttempts", () => {
    const base = { tenantId: "tenant-a", kind: "diagnostics.echo", payload: { message: "hi" } };
    expect(enqueueWorkerJobInputSchema.safeParse({ ...base, maxAttempts: 0 }).success).toBe(false);
    expect(enqueueWorkerJobInputSchema.safeParse({ ...base, maxAttempts: 11 }).success).toBe(false);
  });
});
