import { describe, expect, it, vi } from "vitest";
import { TimeoutError, withRetry } from "./with-retry";

describe("withRetry", () => {
  it("returns on first success", async () => {
    const result = await withRetry(async () => "ok", { retries: 2 });
    expect(result).toBe("ok");
  });

  it("retries transient failures then succeeds", async () => {
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls += 1;
        if (calls < 3) {
          throw new Error("Figma rate limited");
        }
        return "done";
      },
      { retries: 3, baseDelayMs: 1, sleep: async () => undefined },
    );

    expect(result).toBe("done");
    expect(calls).toBe(3);
  });

  it("does not retry non-transient errors", async () => {
    const op = vi.fn(async () => {
      throw new Error("Invalid Figma URL");
    });

    await expect(
      withRetry(op, {
        retries: 3,
        sleep: async () => undefined,
        shouldRetry: (error) =>
          error instanceof Error && /rate limit/i.test(error.message),
      }),
    ).rejects.toThrow(/Invalid Figma URL/);

    expect(op).toHaveBeenCalledTimes(1);
  });

  it("surfaces timeout errors", async () => {
    await expect(
      withRetry(async () => new Promise(() => undefined), {
        timeoutMs: 10,
        retries: 0,
      }),
    ).rejects.toBeInstanceOf(TimeoutError);
  });

  it("uses a caller-supplied delay for one failure instead of backoff", async () => {
    const waits: number[] = [];
    let calls = 0;
    await withRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new Error("rate limit");
        return "ok";
      },
      {
        retries: 2,
        baseDelayMs: 50,
        sleep: async (ms) => {
          waits.push(ms);
        },
        delayMs: (_error, attempt) => (attempt === 0 ? 1_500 : undefined),
      },
    );

    expect(waits).toEqual([1_500, 100]);
  });

  it("clears its deadline timer once the attempt settles", async () => {
    vi.useFakeTimers();
    try {
      await withRetry(async () => "ok", { timeoutMs: 60_000, retries: 0 });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
