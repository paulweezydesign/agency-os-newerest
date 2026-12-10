import type { PolicyGateEffectRunner } from "./policy-gate-service";
import type { PolicyGateActionType } from "./schemas";

/**
 * Test-only. Records approved effects in memory instead of performing them.
 * Runtime code must never import this file.
 */

export type DemoEffectRecord = {
  gateId: string;
  actionType: PolicyGateActionType;
  payload: Record<string, unknown>;
  projectId?: string;
  tenantId: string;
  ranAt: string;
};

export type DemoEffectStore = {
  records: DemoEffectRecord[];
  runCount: () => number;
  clear: () => void;
};

export const createDemoEffectStore = (): DemoEffectStore => {
  const records: DemoEffectRecord[] = [];

  return {
    records,
    runCount: () => records.length,
    clear: () => {
      records.length = 0;
    },
  };
};

export const createDemoEffectRunner = (
  store: DemoEffectStore,
): PolicyGateEffectRunner => {
  return async ({ gateId, actionType, payload, projectId, tenantId }) => {
    const record: DemoEffectRecord = {
      gateId,
      actionType,
      payload,
      projectId,
      tenantId,
      ranAt: new Date().toISOString(),
    };
    store.records.push(record);
    return { effectRan: true, kind: actionType, record };
  };
};
