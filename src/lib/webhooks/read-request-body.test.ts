import { describe, expect, it } from "vitest";
import { readRequestBody } from "./read-request-body";

const LIMIT = 256 * 1024;
const CHUNK = 64 * 1024;

const post = (body: BodyInit | null, headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/webhooks/test", { method: "POST", headers, body });

/** A chunked body with no Content-Length that records how much was pulled from it. */
const streamed = (chunks: number) => {
  let pulled = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull: (controller) => {
      if (pulled === chunks) {
        controller.close();
        return;
      }
      pulled += 1;
      controller.enqueue(new Uint8Array(CHUNK).fill(0x61));
    },
    cancel: () => {
      cancelled = true;
    },
  });
  // Node's fetch needs duplex "half" for a stream body; the DOM typings do not list it.
  const init: RequestInit & { duplex: "half" } = { method: "POST", body, duplex: "half" };
  return {
    request: new Request("http://localhost/api/webhooks/test", init),
    pulled: () => pulled,
    cancelled: () => cancelled,
  };
};

describe("readRequestBody", () => {
  it("returns the exact bytes received, including bytes that are not UTF-8", async () => {
    const bytes = new Uint8Array([0x7b, 0xff, 0x7d]);

    expect(await readRequestBody(post(bytes), LIMIT)).toEqual(bytes);
  });

  it("joins a streamed body of exactly the limit", async () => {
    const { request } = streamed(LIMIT / CHUNK);

    const body = await readRequestBody(request, LIMIT);

    expect(body?.byteLength).toBe(LIMIT);
    expect(body?.every((byte) => byte === 0x61)).toBe(true);
  });

  it("answers an empty body for a request without one", async () => {
    expect(await readRequestBody(post(null), LIMIT)).toEqual(new Uint8Array(0));
  });

  it("refuses a declared Content-Length over the limit without reading the body", async () => {
    const request = post("{}", { "content-length": String(LIMIT + 1) });

    expect(await readRequestBody(request, LIMIT)).toBeNull();
    expect(request.bodyUsed).toBe(false);
  });

  it("stops reading a body sent without Content-Length once it passes the limit", async () => {
    const { request, pulled, cancelled } = streamed(64);

    expect(await readRequestBody(request, LIMIT)).toBeNull();
    expect(pulled()).toBeLessThan(LIMIT / CHUNK + 3);
    expect(cancelled()).toBe(true);
  });
});
