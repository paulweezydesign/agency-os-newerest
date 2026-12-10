import { describe, expect, it } from "vitest";
import { createDemoEffectRunner, createDemoEffectStore } from "./effects.fake";

describe("createDemoEffectRunner", () => {
  it("records an approved effect without performing it", async () => {
    const store = createDemoEffectStore();
    const runEffect = createDemoEffectRunner(store);

    const result = await runEffect({
      gateId: "gate-1",
      correlationId: "corr-1",
      actionType: "client_email",
      payload: { to: "client@example.com" },
      tenantId: "tenant-a",
    });

    expect(store.runCount()).toBe(1);
    expect(store.records[0]).toMatchObject({ gateId: "gate-1", actionType: "client_email" });
    expect(result).toMatchObject({ effectRan: true, kind: "client_email" });
  });
});
