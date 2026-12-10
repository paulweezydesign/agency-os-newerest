import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type {
  WebhookEventRepository,
  WebhookEventRepositoryOptions,
} from "../webhook-event-repository";
import type { WebhookEventKey } from "../schemas";

const startedAt = new Date("2026-12-10T09:00:00.000Z");
const claimTimeoutMs = 60_000;

// Registers the cases every WebhookEventRepository has to pass. Call it inside
// a describe block. Every event id starts with `eventPrefix`, so a durable
// repository's caller can remove the run's records afterwards.
export const registerWebhookEventRepositoryContract = (
  createRepository: (options: WebhookEventRepositoryOptions) => WebhookEventRepository,
  { eventPrefix }: { eventPrefix: string },
) => {
  const newKey = (provider: WebhookEventKey["provider"] = "linear"): WebhookEventKey => ({
    provider,
    eventId: `${eventPrefix}${randomUUID()}`,
  });
  const clockAt = (initial: Date) => {
    let current = initial;
    return {
      now: () => current,
      advance: (ms: number) => {
        current = new Date(current.getTime() + ms);
      },
    };
  };
  const setup = () => {
    const clock = clockAt(startedAt);
    return {
      clock,
      events: createRepository({ now: clock.now, claimTimeoutMs }),
    };
  };

  it("starts a new event once and records it as started", async () => {
    const { events } = setup();
    const key = newKey();

    const claim = await events.start(key);

    expect(claim).toEqual({ status: "started", claimId: expect.any(String) });
    expect(await events.get(key)).toEqual({
      ...key,
      status: "started",
      attempts: 1,
      startedAt: startedAt.toISOString(),
    });
  });

  it("tells a second delivery that the event is in progress while the claim holds", async () => {
    const { clock, events } = setup();
    const key = newKey();
    await events.start(key);

    clock.advance(claimTimeoutMs - 1);

    expect(await events.start(key)).toEqual({ status: "in_progress" });
    expect(await events.get(key)).toMatchObject({ attempts: 1 });
  });

  it("acknowledges a finished event without starting it again", async () => {
    const { clock, events } = setup();
    const key = newKey();
    const claim = await events.start(key);
    if (claim.status !== "started") throw new Error("expected a claim");

    clock.advance(1_000);
    expect(await events.finish(key, claim.claimId)).toBe(true);
    clock.advance(claimTimeoutMs * 10);

    expect(await events.start(key)).toEqual({ status: "finished" });
    expect(await events.finish(key, claim.claimId)).toBe(false);
    expect(await events.get(key)).toEqual({
      ...key,
      status: "finished",
      attempts: 1,
      startedAt: startedAt.toISOString(),
      finishedAt: new Date(startedAt.getTime() + 1_000).toISOString(),
    });
  });

  it("lets a later delivery take over an event that was started and never finished", async () => {
    const { clock, events } = setup();
    const key = newKey();
    const first = await events.start(key);
    if (first.status !== "started") throw new Error("expected a claim");

    clock.advance(claimTimeoutMs);
    const second = await events.start(key);

    expect(second).toEqual({ status: "started", claimId: expect.any(String) });
    if (second.status !== "started") throw new Error("expected a claim");
    expect(second.claimId).not.toBe(first.claimId);
    expect(await events.get(key)).toMatchObject({
      status: "started",
      attempts: 2,
      startedAt: new Date(startedAt.getTime() + claimTimeoutMs).toISOString(),
    });
    // The first delivery lost its claim, so only the second can finish.
    expect(await events.finish(key, first.claimId)).toBe(false);
    expect(await events.finish(key, second.claimId)).toBe(true);
  });

  it("lets the next delivery apply an event whose claim was released", async () => {
    const { events } = setup();
    const key = newKey();
    const claim = await events.start(key);
    if (claim.status !== "started") throw new Error("expected a claim");

    await events.release(key, claim.claimId);

    expect(await events.get(key)).toBeNull();
    expect(await events.start(key)).toEqual({
      status: "started",
      claimId: expect.any(String),
    });
  });

  it("ignores a release or finish with someone else's claim", async () => {
    const { events } = setup();
    const key = newKey();
    await events.start(key);

    await events.release(key, randomUUID());
    expect(await events.finish(key, randomUUID())).toBe(false);

    expect(await events.get(key)).toMatchObject({ status: "started" });
  });

  it("does not release a finished event", async () => {
    const { events } = setup();
    const key = newKey();
    const claim = await events.start(key);
    if (claim.status !== "started") throw new Error("expected a claim");
    await events.finish(key, claim.claimId);

    await events.release(key, claim.claimId);

    expect(await events.start(key)).toEqual({ status: "finished" });
  });

  it("keeps the same event id of different providers apart", async () => {
    const { events } = setup();
    const linear = newKey("linear");
    const stripe = { ...linear, provider: "stripe" as const };
    const claim = await events.start(linear);
    if (claim.status !== "started") throw new Error("expected a claim");
    await events.finish(linear, claim.claimId);

    expect(await events.start(stripe)).toEqual({
      status: "started",
      claimId: expect.any(String),
    });
  });

  it("starts an event only once when two deliveries race", async () => {
    const { events } = setup();
    const key = newKey();

    const claims = await Promise.all([
      events.start(key),
      events.start(key),
      events.start(key),
    ]);

    expect(claims.filter((claim) => claim.status === "started")).toHaveLength(1);
    expect(claims.filter((claim) => claim.status === "in_progress")).toHaveLength(2);
  });

  it("lets only one of two racing deliveries take over a lapsed claim", async () => {
    const { clock, events } = setup();
    const key = newKey();
    await events.start(key);
    clock.advance(claimTimeoutMs);

    const claims = await Promise.all([events.start(key), events.start(key)]);

    expect(claims.filter((claim) => claim.status === "started")).toHaveLength(1);
    expect(await events.get(key)).toMatchObject({ attempts: 2 });
  });

  it("answers a malformed key with nothing and refuses to start it", async () => {
    const { events } = setup();
    const malformed = { provider: "linear" as const, eventId: "" };
    const unknownProvider = {
      provider: "github" as WebhookEventKey["provider"],
      eventId: `${eventPrefix}${randomUUID()}`,
    };

    expect(await events.get(malformed)).toBeNull();
    expect(await events.get(unknownProvider)).toBeNull();
    expect(await events.finish(malformed, randomUUID())).toBe(false);
    await expect(events.release(malformed, randomUUID())).resolves.toBeUndefined();
    await expect(events.start(malformed)).rejects.toThrow();
    await expect(events.start(unknownProvider)).rejects.toThrow();
  });
};
