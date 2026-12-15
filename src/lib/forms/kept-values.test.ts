import { describe, expect, it, vi } from "vitest";
import {
  SAVE_FAILED_MESSAGE,
  keepValuesOnError,
  keptValue,
  keptValuesFrom,
} from "./kept-values";

const form = (entries: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(entries)) data.append(name, value);
  return data;
};

describe("keptValuesFrom", () => {
  it("keeps the typed text and never a password, a file or Next's hidden action fields", () => {
    const data = form({ title: "Launch plan", password: "secret", "$ACTION_ID_abc": "" });
    data.append("upload", new Blob(["x"]), "x.txt");
    data.append("title", "second value");
    expect(keptValuesFrom(data)).toEqual({ title: "Launch plan" });
  });
});

describe("keepValuesOnError", () => {
  it("hands back what was typed with the error when the save fails", async () => {
    const action = keepValuesOnError(async (): Promise<{ error?: string }> => ({ error: "Title is required" }));
    await expect(action({}, form({ title: "  ", body: "Draft body" }))).resolves.toEqual({
      error: "Title is required",
      values: { title: "  ", body: "Draft body" },
    });
  });

  it("returns nothing kept after a save that worked, so the form clears", async () => {
    type State = { error?: string; success?: string };
    const action = keepValuesOnError(async (): Promise<State> => ({ success: "Queued" }));
    await expect(action({ values: { title: "old" } }, form({ title: "New" }))).resolves.toEqual({ success: "Queued" });
  });

  it("does not send the kept text back to the server action", async () => {
    const inner = vi.fn(async (_prev: { error?: string }, _data: FormData): Promise<{ error?: string }> => ({}));
    await keepValuesOnError(inner)({ error: "Earlier", values: { title: "old" } }, form({ title: "New" }));
    expect(inner.mock.calls[0][0]).toEqual({ error: "Earlier" });
  });

  it("keeps the text and says the save failed when the request itself fails", async () => {
    const action = keepValuesOnError(async (): Promise<{ error?: string }> => {
      throw new TypeError("Failed to fetch");
    });
    await expect(action({}, form({ amount: "120.50" }))).resolves.toEqual({
      error: SAVE_FAILED_MESSAGE,
      values: { amount: "120.50" },
    });
  });

  it("keeps the action's own answer, such as a refused value, beside the typed text", async () => {
    type State = { error?: string; invalid?: true };
    const action = keepValuesOnError(async (): Promise<State> => ({ error: "Invalid request", invalid: true }));
    await expect(action({}, form({ amount: "-5" }))).resolves.toEqual({
      error: "Invalid request",
      invalid: true,
      values: { amount: "-5" },
    });
  });

  it("does not carry an earlier refusal or success into a request that failed", async () => {
    type State = { error?: string; invalid?: true; success?: string };
    const action = keepValuesOnError(async (): Promise<State> => {
      throw new TypeError("Failed to fetch");
    });
    for (const prev of [{ error: "Invalid request", invalid: true as const }, { success: "Queued" }]) {
      await expect(action(prev, form({ amount: "120.50" }))).resolves.toEqual({
        error: SAVE_FAILED_MESSAGE,
        values: { amount: "120.50" },
      });
    }
  });

  it("lets a redirect or not-found from Next through", async () => {
    const redirect = Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;replace;/dashboard;307;" });
    const notFound = Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
    for (const error of [redirect, notFound]) {
      const action = keepValuesOnError(async (): Promise<{ error?: string }> => {
        throw error;
      });
      await expect(action({}, form({ name: "Acme" }))).rejects.toBe(error);
    }
  });
});

describe("keptValue", () => {
  it("prefers the kept text, including an empty field, over the usual default", () => {
    expect(keptValue({ values: { subject: "" } }, "subject", "AgencyOS update")).toBe("");
    expect(keptValue({}, "subject", "AgencyOS update")).toBe("AgencyOS update");
    expect(keptValue({ values: {} }, "to")).toBeUndefined();
  });
});
