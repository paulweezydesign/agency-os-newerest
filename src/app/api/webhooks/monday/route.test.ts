import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MONDAY_WEBHOOK_MAX_BYTES } from "@/lib/monday-sync/monday-webhook-api";
import { createInMemorySyncLogRepository } from "@/lib/monday-sync/sync-log-repository";
import {
  BOARD_ID,
  ITEM_ID,
  SIGNING_SECRET,
  signMondayToken,
  statusChangeEvent,
} from "@/lib/monday-sync/testing/monday-webhook-fixtures";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { createInMemoryWebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";

const factories = vi.hoisted(() => ({
  unavailable: new Error("Synthetic storage unavailable"),
  runtime: vi.fn(),
  linearSync: vi.fn(async () => undefined),
}));
vi.mock("@/lib/monday-sync/get-monday-runtime", () => ({ getMondayRuntime: factories.runtime }));
vi.mock("@/lib/linear/get-linear-runtime", () => ({
  getLinearRuntime: async () => ({ syncTask: factories.linearSync }),
}));

import { POST } from "./route";

const URL_SENT_TO = "https://agencyos.test/api/webhooks/monday";

const post = (body: BodyInit, headers: Record<string, string> = {}) =>
  new Request(URL_SENT_TO, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });

// What Monday.com holds after the delivered change.
const doneItem = {
  id: ITEM_ID,
  title: "Draft homepage",
  description: "Agency scope",
  status: "done",
  statusLabel: "Done",
  assignee: null,
};

const freshToken = () => {
  const now = Math.floor(Date.now() / 1000);
  return signMondayToken({ aud: URL_SENT_TO, iat: now, exp: now + 300 });
};

const connect = () => {
  vi.stubEnv("MONDAY_SIGNING_SECRET", SIGNING_SECRET);
  vi.stubEnv("MONDAY_API_TOKEN", "test-token");
  vi.stubEnv("MONDAY_BOARD_ID", BOARD_ID);
};

beforeEach(() => {
  vi.clearAllMocks();
  factories.runtime.mockImplementation(() => {
    throw factories.unavailable;
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/webhooks/monday", () => {
  it.each([
    { label: "development", node: "development", vercel: undefined, vercelEnv: undefined },
    { label: "test", node: "test", vercel: undefined, vercelEnv: undefined },
    { label: "production", node: "production", vercel: undefined, vercelEnv: undefined },
    { label: "Vercel Production", node: "production", vercel: "1", vercelEnv: "production" },
    { label: "a Vercel Preview", node: "development", vercel: "1", vercelEnv: "preview" },
    { label: "a Vercel Preview with test NODE_ENV", node: "test", vercel: undefined, vercelEnv: "preview" },
    { label: "Vercel with no tier", node: "development", vercel: "1", vercelEnv: undefined },
    { label: "Vercel development", node: "development", vercel: undefined, vercelEnv: "development" },
    { label: "an unset NODE_ENV", node: undefined, vercel: undefined, vercelEnv: undefined },
    { label: "an unknown NODE_ENV", node: "staging", vercel: undefined, vercelEnv: undefined },
  ])(
    "answers 503 in $label without reading the body while MONDAY_SIGNING_SECRET is not set",
    async ({ node, vercel, vercelEnv }) => {
      vi.stubEnv("NODE_ENV", node);
      vi.stubEnv("VERCEL", vercel);
      vi.stubEnv("VERCEL_ENV", vercelEnv);
      vi.stubEnv("MONDAY_API_TOKEN", "test-token");
      vi.stubEnv("MONDAY_BOARD_ID", BOARD_ID);
      const request = post(JSON.stringify(statusChangeEvent()), { authorization: freshToken() });
      const reads = [
        vi.spyOn(request, "arrayBuffer"),
        vi.spyOn(request, "text"),
        vi.spyOn(request, "json"),
      ];

      const response = await POST(request);

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "The Monday.com webhook is not configured" });
      for (const read of reads) expect(read).not.toHaveBeenCalled();
      expect(request.bodyUsed).toBe(false);
      expect(factories.runtime).not.toHaveBeenCalled();
    },
  );

  it("answers 503 without reading the body while Monday.com is not connected", async () => {
    vi.stubEnv("MONDAY_SIGNING_SECRET", SIGNING_SECRET);
    const request = post(JSON.stringify({ challenge: "test-challenge" }));

    const response = await POST(request);

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "The Monday.com webhook needs Monday.com to be connected",
    });
    expect(request.bodyUsed).toBe(false);
    expect(factories.runtime).not.toHaveBeenCalled();
  });

  it("answers Monday.com's URL challenge", async () => {
    connect();

    const response = await POST(post(JSON.stringify({ challenge: "test-challenge" })));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ challenge: "test-challenge" });
    expect(factories.runtime).not.toHaveBeenCalled();
  });

  it("refuses an unsigned event with 401 before initialising storage", async () => {
    connect();

    const response = await POST(post(JSON.stringify(statusChangeEvent())));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unsigned webhook request" });
    expect(factories.runtime).not.toHaveBeenCalled();
  });

  it("refuses a bad signature with 401 before initialising storage", async () => {
    connect();
    const forged = signMondayToken({ aud: URL_SENT_TO }, { secret: "test-other-secret" });

    const response = await POST(post(JSON.stringify(statusChangeEvent()), { authorization: forged }));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Invalid webhook signature" });
    expect(factories.runtime).not.toHaveBeenCalled();
  });

  it("refuses a body declared over the size limit without reading it", async () => {
    connect();
    const request = post("{}", {
      authorization: freshToken(),
      "content-length": String(MONDAY_WEBHOOK_MAX_BYTES + 1),
    });

    const response = await POST(request);

    expect(response.status).toBe(413);
    expect(request.bodyUsed).toBe(false);
    expect(factories.runtime).not.toHaveBeenCalled();
  });

  it("verifies the token against the address it was sent to and applies the change", async () => {
    connect();
    const tasks = createInMemoryTaskRepository();
    const task = await tasks.create({
      tenantId: "tenant-synthetic",
      projectId: "project-synthetic",
      title: "Draft homepage",
      description: "Agency scope",
      status: "todo",
      assignee: "synthetic-assignee",
      mondayItemId: ITEM_ID,
    });
    factories.runtime.mockResolvedValue({
      tasks,
      syncLogs: createInMemorySyncLogRepository(),
      events: createInMemoryWebhookEventRepository(),
      readItem: vi.fn(async () => doneItem),
    });

    const response = await POST(
      post(JSON.stringify(statusChangeEvent({ label: "Done" })), { authorization: freshToken() }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: "success", taskId: task.id });
    const stored = await tasks.getByTenantAndId("tenant-synthetic", task.id);
    expect(stored).toMatchObject({ status: "done", assignee: "synthetic-assignee" });
    // Outside a request scope the mirror to Linear runs before the response.
    expect(factories.linearSync).toHaveBeenCalledExactlyOnceWith(stored);
  });

  it("compares the token with the address Monday.com used, not the one the server listens on", async () => {
    connect();
    const tasks = createInMemoryTaskRepository();
    const task = await tasks.create({
      tenantId: "tenant-synthetic",
      projectId: "project-synthetic",
      title: "Draft homepage",
      description: "Agency scope",
      status: "todo",
      assignee: null,
      mondayItemId: ITEM_ID,
    });
    factories.runtime.mockResolvedValue({
      tasks,
      syncLogs: createInMemorySyncLogRepository(),
      events: createInMemoryWebhookEventRepository(),
      readItem: vi.fn(async () => doneItem),
    });
    // Under `next start`, request.url names the server's own host and port.
    const sentVia = (host: string) =>
      new Request("http://localhost:3000/api/webhooks/monday", {
        method: "POST",
        headers: { "content-type": "application/json", host, authorization: freshToken() },
        body: JSON.stringify(statusChangeEvent({ label: "Done" })),
      });

    const elsewhere = await POST(sentVia("other.test"));
    expect(elsewhere.status).toBe(401);
    expect(await elsewhere.json()).toEqual({ error: "Webhook token was issued for another address" });
    expect(factories.runtime).not.toHaveBeenCalled();

    const response = await POST(sentVia("agencyos.test"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: "success", taskId: task.id });
  });

  it("does not hide a storage failure for a verified event", async () => {
    connect();

    await expect(
      POST(post(JSON.stringify(statusChangeEvent()), { authorization: freshToken() })),
    ).rejects.toBe(factories.unavailable);
    expect(factories.runtime).toHaveBeenCalledTimes(1);
  });
});
