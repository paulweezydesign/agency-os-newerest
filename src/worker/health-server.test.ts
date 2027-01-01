import { afterEach, describe, expect, it } from "vitest";
import { startHealthServer } from "./health-server";

let close: (() => Promise<void>) | undefined;

afterEach(async () => {
  await close?.();
  close = undefined;
});

describe("startHealthServer", () => {
  it("answers 200 while healthy and 503 otherwise", async () => {
    let healthy = true;
    const server = await startHealthServer({ port: 0, workerId: "worker-a", isHealthy: () => healthy });
    close = server.close;
    const url = `http://127.0.0.1:${server.port}/healthz`;

    const ok = await fetch(url);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ status: "ok", workerId: "worker-a" });

    healthy = false;
    expect((await fetch(url)).status).toBe(503);
    expect((await fetch(`http://127.0.0.1:${server.port}/other`)).status).toBe(404);
  });
});
