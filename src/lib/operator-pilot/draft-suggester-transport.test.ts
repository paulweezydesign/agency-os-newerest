import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPilotDraftSuggester } from "./draft-suggester";

// Real pinned Mastra/OpenAI serialization and parsing, entirely intercepted HTTP.
// This is not a test of account entitlement or live model quality.
const env = { AGENCYOS_OPERATOR_PILOT: "true", AGENCYOS_OPERATOR_PILOT_AI_DRAFT: "true", OPENAI_API_KEY: "synthetic-test-key" };
const input = { name: "Sonoran Outdoor Co.", score: 70, route: "onboard", reason: "Confirm launch date and brand assets" } as const;
const suggestion = { subject: "A quick question about your launch", body: "Hi Sonoran Outdoor Co.,\n\nWhen would you like to launch?\n\n[Your name]" };
type CapturedRequest = { url: string; body: Record<string, unknown>; authorization: string | null };
let requests: CapturedRequest[];

const response = (text: string, incomplete = false) => new Response(JSON.stringify({
  id: "resp_test", created_at: 1, model: "gpt-6-astra",
  status: incomplete ? "incomplete" : "completed",
  output: [{ type: "message", id: "msg_test", role: "assistant", content: [{ type: "output_text", text, annotations: [] }] }],
  incomplete_details: incomplete ? { reason: "max_output_tokens" } : null,
  usage: { input_tokens: 100, output_tokens: 50 },
}), { headers: { "Content-Type": "application/json" } });

const intercept = (reply: () => Response) => vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const target = String(url);
  if (target !== "https://api.openai.com/v1/responses") throw new Error("Unexpected network destination in offline test");
  requests.push({ url: target, body: JSON.parse(String(init?.body)), authorization: new Headers(init?.headers).get("authorization") });
  return reply();
}));
const signal = () => new AbortController().signal;

beforeEach(() => {
  requests = [];
  vi.stubEnv("OPENAI_BASE_URL", undefined);
  vi.stubEnv("MASTRA_OFFLINE", "true");
  vi.stubEnv("MASTRA_AUTO_REFRESH_PROVIDERS", "false");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("pilot draft suggestion transport (offline)", () => {
  it("sends one bounded, tool-free request for the exact model with only the four lead fields", async () => {
    intercept(() => response(JSON.stringify(suggestion)));
    const suggester = await createPilotDraftSuggester(env);
    // A caller that passes a whole record must not leak the rest of it.
    const record = { ...input, email: "sonoran@example.test", id: "00000000-0000-4000-8000-000000000000" };
    expect(await suggester.suggest(record, signal())).toEqual(suggestion);
    expect(requests).toHaveLength(1);
    const [{ authorization, body }] = requests;
    expect(authorization).toBe("Bearer synthetic-test-key");
    expect(JSON.stringify(body)).not.toContain("synthetic-test-key");
    expect(body).toMatchObject({
      model: "gpt-6-astra", store: false, service_tier: "default", reasoning: { effort: "low" }, max_output_tokens: 1500,
    });
    expect(body.tools ?? []).toEqual([]);
    const messages = body.input as { role: string; content: string | { type: string; text: string }[] }[];
    expect(messages.map(({ role }) => role)).toEqual(["developer", "user"]);
    const [, user] = messages;
    if (typeof user.content === "string") throw Error("expected structured user content");
    expect(user.content.map(({ text }) => JSON.parse(text))).toEqual([input]);
    expect(JSON.stringify(body)).not.toContain("example.test");
  });

  it("asks for a strict schema that uses only keywords the provider supports on strings", async () => {
    intercept(() => response(JSON.stringify(suggestion)));
    await (await createPilotDraftSuggester(env)).suggest(input, signal());
    const { format } = requests[0].body.text as { format: { type: string; strict: boolean; schema: {
      type: string; required: string[]; additionalProperties: boolean; properties: Record<string, Record<string, unknown>>;
    } } };
    expect(format).toMatchObject({ type: "json_schema", strict: true });
    expect(format.schema).toMatchObject({ type: "object", required: ["subject", "body"], additionalProperties: false });
    expect(Object.keys(format.schema.properties)).toEqual(["subject", "body"]);
    for (const property of Object.values(format.schema.properties)) {
      expect(Object.keys(property).sort()).toEqual(["description", "type"]);
      expect(property.type).toBe("string");
    }
  });

  it.each([401, 404, 429, 500])("does not retry or change models after HTTP %s", async status => {
    intercept(() => new Response(JSON.stringify({ error: { message: "Synthetic provider failure", type: "test_error" } }), {
      status, headers: { "Content-Type": "application/json" },
    }));
    const suggester = await createPilotDraftSuggester(env);
    await expect(suggester.suggest(input, signal())).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });

  it("rejects a token-limited response even when its JSON is valid", async () => {
    intercept(() => response(JSON.stringify(suggestion), true));
    const suggester = await createPilotDraftSuggester(env);
    await expect(suggester.suggest(input, signal())).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });

  it.each([
    ["text that is not JSON", "Here is your draft!"],
    ["a missing field", JSON.stringify({ subject: "Only a subject" })],
    ["an extra field", JSON.stringify({ ...suggestion, sendNow: true })],
  ])("rejects %s without a second request", async (_name, text) => {
    intercept(() => response(text));
    const suggester = await createPilotDraftSuggester(env);
    await expect(suggester.suggest(input, signal())).rejects.toThrow();
    expect(requests).toHaveLength(1);
  });

  it("makes no request once the caller has cancelled", async () => {
    intercept(() => response(JSON.stringify(suggestion)));
    const controller = new AbortController();
    controller.abort();
    await expect((await createPilotDraftSuggester(env)).suggest(input, controller.signal)).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });
});
