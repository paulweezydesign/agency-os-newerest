import { beforeEach, describe, expect, it, vi } from "vitest";
import { handlePilot } from "./api";
import { pilotEnabled } from "./config";
import { mongoPilotStore, pilotConfig, type PilotStore } from "./store";
import type { Lead } from "./pilot";

const id = "00000000-0000-4000-8000-000000000000";
const assessmentId = "00000000-0000-4000-8000-000000000001";
const draftId = "00000000-0000-4000-8000-000000000002";
const decisionId = "00000000-0000-4000-8000-000000000003";
const user = { id: "github:101", tenantId: "studio", role: "admin" };
const env = { AGENCYOS_OPERATOR_PILOT: "true" };
const fixed = "2026-11-29T03:00:00.000Z";
const rows = new Map<string, Lead>();
const writes = vi.fn();
const store: PilotStore = {
  list: async (tenant) => [...rows.values()].filter((r) => r.tenantId === tenant),
  get: async (tenant, leadId) => {
    const r = rows.get(leadId);
    return r?.tenantId === tenant ? structuredClone(r) : null;
  },
  insert: async (lead) => {
    if (rows.has(lead.id)) return false;
    rows.set(lead.id, structuredClone(lead));
    return true;
  },
  replace: async (lead, expected) => {
    const r = rows.get(lead.id);
    if (!r || r.version !== expected || r.tenantId !== lead.tenantId) return false;
    writes(lead);
    rows.set(lead.id, structuredClone(lead));
    return true;
  },
};
const load = vi.fn(async () => store);
const invoke = (
  method: string, data?: object, opts?: { detail?: boolean; session?: { user: typeof user } | null; env?: typeof env; contentType?: string },
) => handlePilot({
  session: opts?.session !== undefined ? opts.session : { user },
  env: opts?.env ?? env, load, id: opts?.detail ? id : undefined, now: () => fixed,
  request: new Request("https://app.example.test/api/operator-pilot", {
    method, body: data === undefined ? undefined : JSON.stringify(data),
    headers: { "Content-Type": opts?.contentType ?? "application/json" },
  }),
});
const create = (email = "sonoran@example.test") => invoke("POST", { id, name: "Sonoran Outdoor Co.", email });

describe("isolated pilot configuration", () => {
  it("off by default, never on production or the verified demo, and real mode excludes local seed auth", () => {
    expect(pilotEnabled({})).toBe(false);
    expect(pilotEnabled(env)).toBe(true);
    for (const off of [
      { VERCEL_ENV: "production" }, { VERCEL_TARGET_ENV: "production" },
      { AGENCYOS_DRY_RUN_WORKFLOW: "true" }, { NODE_ENV: "production" },
      { AGENCYOS_OPERATOR_PILOT_REAL_LEADS: "true" },
      { AGENCYOS_OPERATOR_PILOT_REAL_LEADS: "true", NODE_ENV: "production", VERCEL_ENV: "preview", AGENCYOS_ENABLE_DEMO_AUTH: "true" },
    ]) expect(pilotEnabled({ ...env, ...off })).toBe(false);
  });
  it("does not fall back to the core, a shared database name, or an implicit namespace", () => {
    const core = "mongodb://localhost:27017/agencyos_core";
    const name = "agencyos_pilot_local";
    const uri = `mongodb://localhost:27017/${name}`;
    expect(pilotConfig({ ...env, MONGODB_URI: core, AGENCYOS_OPERATOR_PILOT_MONGODB_URI: uri })).toEqual({ name, uri });
    for (const other of [undefined, core, "mongodb://localhost:27017", uri]) {
      expect(() => pilotConfig({ ...env, MONGODB_URI: uri, AGENCYOS_OPERATOR_PILOT_MONGODB_URI: other })).toThrow();
    }
  });
  it("permits a distinct PR namespace on the original connection only in a synthetic protected Preview", () => {
    const name = "agencyos_pilot_pr32";
    const uri = "mongodb://localhost:27017/agencyos_core?authSource=admin";
    const shared = { ...env, NODE_ENV: "production", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview",
      MONGODB_URI: uri, AGENCYOS_OPERATOR_PILOT_SHARED_REHEARSAL_DB: name };
    expect(pilotConfig(shared)).toEqual({ uri, name });
    for (const override of [
      { NODE_ENV: "development" }, { VERCEL_ENV: "production" }, { VERCEL_TARGET_ENV: "production" },
      { VERCEL_TARGET_ENV: "other" }, { AGENCYOS_ENABLE_DEMO_AUTH: "true" },
      { AGENCYOS_OPERATOR_PILOT_REAL_LEADS: "true" }, { AGENCYOS_DRY_RUN_WORKFLOW: "true" },
      { AGENCYOS_OPERATOR_PILOT_SHARED_REHEARSAL_DB: "", AGENCYOS_OPERATOR_PILOT_MONGODB_URI: undefined },
      { AGENCYOS_OPERATOR_PILOT_SHARED_REHEARSAL_DB: "agencyos_core" },
      { AGENCYOS_OPERATOR_PILOT_MONGODB_URI: "mongodb://localhost/agencyos_pilot_other" },
      { MONGODB_URI: "mongodb://localhost/AGENCYOS_PILOT_PR32" },
    ]) expect(() => pilotConfig({ ...shared, ...override })).toThrow();
  });
});

describe("operator pilot API", () => {
  beforeEach(() => { rows.clear(); load.mockClear(); writes.mockClear(); });

  it("rejects unauthenticated, portal, disabled and invalid JSON content types without using storage", async () => {
    expect((await invoke("GET", undefined, { session: null })).status).toBe(401);
    expect((await invoke("GET", undefined, { session: { user: { ...user, role: "client" } } })).status).toBe(403);
    expect((await invoke("GET", undefined, { env: { AGENCYOS_OPERATOR_PILOT: "false" } })).status).toBe(404);
    expect((await invoke("POST", { id }, { contentType: "text/plain" })).status).toBe(415);
    expect((await create("contact@example.com")).status).toBe(400);
    expect((await invoke("POST", { id, name: "x".repeat(25_000) })).status).toBe(400);
    expect(load).not.toHaveBeenCalled();
  });
  it("saves, audits and reads the lead in a separate request, without accepting a tenant from the caller", async () => {
    const created = await create();
    expect(created.status).toBe(201);
    expect((await created.json()).assessment).toBeNull();
    expect((await create()).status).toBe(200);
    const outsider = { user: { ...user, tenantId: "other-studio" } };
    expect((await invoke("GET", undefined, { detail: true, session: outsider })).status).toBe(404);
    expect(await (await invoke("GET", undefined, { session: outsider })).json()).toEqual([]);
    const assessment = { kind: "assess", requestId: assessmentId, version: 0, score: 70, reason: "Confirm timeline" };
    expect((await invoke("PATCH", assessment, { detail: true, session: outsider })).status).toBe(404);
    expect((await invoke("PATCH", { ...assessment, actor: "someone else" }, { detail: true })).status).toBe(400);
    expect((await invoke("PATCH", assessment, { detail: true })).status).toBe(200);
    expect((await invoke("PATCH", { kind: "draft", requestId: draftId, version: 1, subject: "Design inquiry", body: "When should we launch?" }, { detail: true })).status).toBe(200);
    const decision = { kind: "decide", requestId: decisionId, version: 2, draftId, outcome: "approved" };
    const [first, second] = await Promise.all([invoke("PATCH", decision, { detail: true }), invoke("PATCH", decision, { detail: true })]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(writes).toHaveBeenCalledTimes(3);
    expect((await invoke("PATCH", { ...decision, outcome: "declined" }, { detail: true })).status).toBe(409);
    const reopened = await invoke("GET", undefined, { detail: true });
    expect(reopened.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await reopened.json()).toMatchObject({
      id, version: 3, assessment: { score: 70, reason: "Confirm timeline" },
      draft: { id: draftId, body: "When should we launch?" },
      decision: { draftId, outcome: "approved", actor: user.id, at: fixed },
    });
  });
  it("writes the document and audit together using tenant, ID and expected version", async () => {
    const replaceOne = vi.fn(async () => ({ matchedCount: 1 }));
    const collection = { replaceOne } as unknown as Parameters<typeof mongoPilotStore>[0];
    await create();
    await invoke("PATCH", { kind: "assess", requestId: assessmentId, version: 0, score: 0, reason: "Not a fit" }, { detail: true });
    const lead = rows.get(id);
    if (!lead) throw Error("missing lead");
    expect(await mongoPilotStore(collection).replace(lead, 0)).toBe(true);
    expect(replaceOne).toHaveBeenCalledWith({ _id: id, tenantId: user.tenantId, version: 0 },
      expect.objectContaining({ _id: id, version: 1, history: expect.arrayContaining([
        expect.objectContaining({ event: expect.objectContaining({ kind: "assess" }) }),
      ]) }));
  });
});
