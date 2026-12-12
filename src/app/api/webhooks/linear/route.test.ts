import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LINEAR_WEBHOOK_MAX_BYTES } from "@/lib/linear/linear-webhook-api";
import { createInMemorySyncLogRepository } from "@/lib/linear/sync-log-repository";
import {
  issueUpdatePayload,
  LINEAR_ISSUE_ID,
  LINEAR_STATES,
  signedDelivery,
  signLinearBody,
  WEBHOOK_SECRET,
} from "@/lib/linear/testing/linear-webhook-fixtures";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { createInMemoryWebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";

const factories = vi.hoisted(() => ({
  unavailable: new Error("Synthetic storage unavailable"),
  runtime: vi.fn(),
  mondaySync: vi.fn(async () => undefined),
}));
vi.mock("@/lib/linear/get-linear-runtime", () => ({ getLinearRuntime: factories.runtime }));
vi.mock("@/lib/monday-sync/get-monday-runtime", () => ({
  getMondayRuntime: async () => ({ syncTask: factories.mondaySync }),
}));

import { POST } from "./route";

const post = (body: BodyInit, headers: Record<string, string>) =>
  new Request("http://localhost/api/webhooks/linear", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
    body,
  });

const statusChange = () =>
  issueUpdatePayload({
    state: LINEAR_STATES.done,
    updatedFrom: { stateId: LINEAR_STATES.todo.id },
    webhookTimestamp: Date.now(),
  });

beforeEach(() => {
  vi.clearAllMocks();
  factories.runtime.mockImplementation(() => {
    throw factories.unavailable;
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/webhooks/linear", () => {
  it.each(["development", "test", "production"])(
    "answers 503 in %s without reading the body while LINEAR_WEBHOOK_SECRET is not set",
    async (node) => {
      vi.stubEnv("NODE_ENV", node);
      const { rawBody, signature } = signedDelivery(statusChange());
      const request = post(rawBody, { "linear-signature": signature });
      const reads = [
        vi.spyOn(request, "arrayBuffer"),
        vi.spyOn(request, "text"),
        vi.spyOn(request, "json"),
      ];

      const response = await POST(request);

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "The Linear webhook is not configured" });
      for (const read of reads) expect(read).not.toHaveBeenCalled();
      expect(request.bodyUsed).toBe(false);
      expect(factories.runtime).not.toHaveBeenCalled();
    },
  );

  it("refuses a bad signature with 401 before initialising storage", async () => {
    vi.stubEnv("LINEAR_WEBHOOK_SECRET", WEBHOOK_SECRET);
    const { rawBody } = signedDelivery(statusChange());

    const response = await POST(post(rawBody, { "linear-signature": "0".repeat(64) }));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Invalid webhook signature" });
    expect(factories.runtime).not.toHaveBeenCalled();
  });

  it("refuses a body declared over the size limit without reading it", async () => {
    vi.stubEnv("LINEAR_WEBHOOK_SECRET", WEBHOOK_SECRET);
    const request = post("{}", { "content-length": String(LINEAR_WEBHOOK_MAX_BYTES + 1) });

    const response = await POST(request);

    expect(response.status).toBe(413);
    expect(request.bodyUsed).toBe(false);
    expect(factories.runtime).not.toHaveBeenCalled();
  });

  it("stops reading a body sent without Content-Length once it passes the size limit", async () => {
    vi.stubEnv("LINEAR_WEBHOOK_SECRET", WEBHOOK_SECRET);
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    const chunks = (2 * LINEAR_WEBHOOK_MAX_BYTES) / chunk.byteLength;
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        if (pulled === chunks) {
          controller.close();
          return;
        }
        pulled += 1;
        controller.enqueue(chunk);
      },
    });
    // Node's fetch needs duplex "half" for a stream body; the DOM typings do not list it.
    const init: RequestInit & { duplex: "half" } = { method: "POST", body, duplex: "half" };

    const response = await POST(new Request("http://localhost/api/webhooks/linear", init));

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "Webhook payload too large" });
    expect(pulled).toBeLessThan(chunks / 2 + 3);
    expect(factories.runtime).not.toHaveBeenCalled();
  });

  it("verifies the bytes it received and applies the change", async () => {
    vi.stubEnv("LINEAR_WEBHOOK_SECRET", WEBHOOK_SECRET);
    const tasks = createInMemoryTaskRepository();
    const syncLogs = createInMemorySyncLogRepository();
    const task = await tasks.create({
      tenantId: "tenant-synthetic",
      projectId: "project-synthetic",
      title: "Draft homepage",
      description: "Agency scope",
      status: "todo",
      assignee: "synthetic-assignee",
      linearIssueId: LINEAR_ISSUE_ID,
    });
    factories.runtime.mockResolvedValue({
      tasks,
      syncLogs,
      events: createInMemoryWebhookEventRepository(),
      findUserId: vi.fn(async () => null),
    });
    // Signed as sent, with spacing: a re-serialised parsed body would not verify.
    const { rawBody, signature } = signLinearBody(JSON.stringify(statusChange(), null, 1));

    const response = await POST(post(rawBody, { "linear-signature": signature }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ outcome: "success", taskId: task.id });
    const stored = await tasks.getByTenantAndId("tenant-synthetic", task.id);
    expect(stored).toMatchObject({ status: "done", assignee: "synthetic-assignee" });
    // Outside a request scope the mirror to Monday.com runs before the response.
    expect(factories.mondaySync).toHaveBeenCalledExactlyOnceWith(stored);
  });

  it("does not hide a storage failure for a verified event", async () => {
    vi.stubEnv("LINEAR_WEBHOOK_SECRET", WEBHOOK_SECRET);
    const { rawBody, signature } = signedDelivery(statusChange());

    await expect(POST(post(rawBody, { "linear-signature": signature }))).rejects.toBe(
      factories.unavailable,
    );
    expect(factories.runtime).toHaveBeenCalledTimes(1);
  });
});
