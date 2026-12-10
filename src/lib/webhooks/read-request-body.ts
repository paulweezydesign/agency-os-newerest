/**
 * The request body exactly as received, or null when it is larger than
 * `maxBytes`. A body sent without Content-Length (chunked) is read only up to
 * the limit, so an oversized request is never held in memory in full. Linear's
 * own webhook handler reads the body the same way:
 * https://github.com/linear/linear/blob/master/packages/sdk/src/webhooks/client.ts
 */
export const readRequestBody = async (
  request: Request,
  maxBytes: number,
): Promise<Uint8Array | null> => {
  if (Number(request.headers.get("content-length")) > maxBytes) return null;
  if (request.body === null) return new Uint8Array(0);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }

  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
};
