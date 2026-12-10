import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const factories = vi.hoisted(() => ({
  unavailable: new Error("Synthetic storage unavailable"),
  linear: vi.fn(), monday: vi.fn(),
}));
vi.mock("@/lib/linear/get-linear-runtime", () => ({ getLinearRuntime: factories.linear }));
vi.mock("@/lib/monday-sync/get-monday-runtime", () => ({ getMondayRuntime: factories.monday }));

import { POST as mondayPost } from "./monday/route";

const trackerBody = (status: string) => ({ action: "update", data: { id: "synthetic-tracker-id", title: "Synthetic task", description: "Synthetic description", status, assignee: "synthetic-assignee" } });
const request = (body: unknown) => new Request("http://localhost/api/webhooks/test", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const routes = [
  { name: "Monday", post: mondayPost, body: () => trackerBody("working_on_it"), error: "The Monday.com webhook is not configured" },
];
const expectNoFactories = () => {
  expect(factories.linear).not.toHaveBeenCalled();
  expect(factories.monday).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("VERCEL_ENV", undefined);
  for (const factory of [factories.linear, factories.monday]) {
    factory.mockImplementation(() => { throw factories.unavailable; });
  }
});
afterEach(() => vi.unstubAllEnvs());

describe.each(routes)("$name synthetic-only webhook", (route) => {
  it.each([
    { label: "ordinary development", node: "development", vercel: undefined, vercelEnv: undefined },
    { label: "ordinary test", node: "test", vercel: undefined, vercelEnv: undefined },
    { label: "production", node: "production", vercel: undefined, vercelEnv: undefined },
    { label: "Vercel production", node: "production", vercel: "1", vercelEnv: "production" },
    { label: "Preview with development NODE_ENV", node: "development", vercel: undefined, vercelEnv: "preview" },
    { label: "Vercel with no tier", node: "development", vercel: "1", vercelEnv: undefined },
    { label: "Vercel development", node: "development", vercel: undefined, vercelEnv: "development" },
    { label: "Preview with test NODE_ENV", node: "test", vercel: undefined, vercelEnv: "preview" },
    { label: "unspecified runtime", node: undefined, vercel: undefined, vercelEnv: undefined },
    { label: "unknown runtime", node: "staging", vercel: undefined, vercelEnv: undefined },
  ])("fails closed in $label before parsing or initialization", async ({ node, vercel, vercelEnv }) => {
    vi.stubEnv("NODE_ENV", node);
    vi.stubEnv("VERCEL", vercel);
    vi.stubEnv("VERCEL_ENV", vercelEnv);
    const incoming = request(route.body());
    const readJson = vi.spyOn(incoming, "json");
    const readText = vi.spyOn(incoming, "text");
    const response = await route.post(incoming);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: route.error });
    expectNoFactories();
    expect(readJson).not.toHaveBeenCalled();
    expect(readText).not.toHaveBeenCalled();
  });
});
