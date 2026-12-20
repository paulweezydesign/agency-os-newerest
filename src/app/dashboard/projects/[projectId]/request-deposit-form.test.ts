import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DepositActionState } from "./actions";

type FormAction = (prev: DepositActionState, data: FormData) => Promise<DepositActionState>;

const mocks = vi.hoisted(() => ({
  // What the form hands useActionState, so a test can submit through it.
  action: undefined as FormAction | undefined,
}));

vi.mock("./actions", () => ({ requestDepositAction: vi.fn() }));
vi.mock("react", async (importActual) => ({
  ...(await importActual<typeof import("react")>()),
  useActionState: (action: FormAction, initial: DepositActionState) => {
    mocks.action = action;
    return [initial, vi.fn(), false];
  },
}));

import { STRIPE_MAX_AMOUNT_CENTS } from "@/lib/stripe/stripe-client";
import { requestDepositAction } from "./actions";
import { RequestDepositForm, withRequestKey } from "./request-deposit-form";

const amount = (value: string) => {
  const data = new FormData();
  data.set("amount", value);
  return data;
};

// Answers each submit with the next answer, and records the key it carried.
const answering = (...answers: (() => Promise<DepositActionState>)[]) => {
  const keys: unknown[] = [];
  const action = async (_prev: DepositActionState, data: FormData) => {
    keys.push(data.get("requestKey"));
    return answers.shift()!();
  };
  return { action, keys };
};

describe("the Request deposit form's request key", () => {
  afterEach(() => {
    vi.mocked(requestDepositAction).mockReset();
  });

  it("is the same while a submit is retried, and new once the Deposit is requested", async () => {
    const { action, keys } = answering(
      () => Promise.reject(new TypeError("Failed to fetch")),
      async () => ({ error: "Unable to request a Deposit" }),
      async () => ({ success: "Deposit requested." }),
      async () => ({ success: "Deposit requested." }),
    );
    const submit = withRequestKey(action, { current: null });

    await expect(submit({}, amount("500"))).rejects.toThrow("Failed to fetch");
    await submit({}, amount("500"));
    await submit({}, amount("500"));
    await submit({}, amount("700"));

    expect(keys[0]).toMatch(/^[\w-]{8,100}$/);
    expect(keys.slice(0, 3)).toEqual([keys[0], keys[0], keys[0]]);
    expect(keys[3]).toMatch(/^[\w-]{8,100}$/);
    expect(keys[3]).not.toBe(keys[0]);
  });

  it("differs between two forms", async () => {
    const one = answering(async () => ({ success: "Deposit requested." }));
    const two = answering(async () => ({ success: "Deposit requested." }));

    await withRequestKey(one.action, { current: null })({}, amount("500"));
    await withRequestKey(two.action, { current: null })({}, amount("500"));

    expect(one.keys[0]).not.toBe(two.keys[0]);
  });

  it("is what the form itself sends: the same for a retry after a lost answer, new after a Deposit is requested", async () => {
    vi.mocked(requestDepositAction)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce({ success: "Deposit requested." })
      .mockResolvedValueOnce({ success: "Deposit requested." });
    renderToStaticMarkup(createElement(RequestDepositForm, { projectId: "project-1" }));

    for (const value of ["500", "500", "700"]) await mocks.action!({}, amount(value));

    const sent = vi.mocked(requestDepositAction).mock.calls;
    const keys = sent.map(([, , data]) => data.get("requestKey"));
    expect(sent.map(([projectId]) => projectId)).toEqual(["project-1", "project-1", "project-1"]);
    expect(keys[0]).toMatch(/^[\w-]{8,100}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});

describe("the Request deposit form's amount field", () => {
  it("lets the browser refuse more than Stripe can charge, before the form is sent", () => {
    const html = renderToStaticMarkup(createElement(RequestDepositForm, { projectId: "project-1" }));
    const field = html.match(/<input[^>]*name="amount"[^>]*>/)?.[0] ?? "";

    expect(field).toContain(`max="${(STRIPE_MAX_AMOUNT_CENTS / 100).toFixed(2)}"`);
    expect(field).toContain('min="0.01"');
    expect(field).toContain('step="0.01"');
  });
});
