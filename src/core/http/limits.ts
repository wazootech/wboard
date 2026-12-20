import type { IncomingMessage } from "node:http";

/** MAX_BODY_BYTES is the largest request body served by default: 128 MB, the limit Bun.serve had. */
export const MAX_BODY_BYTES = 128 * 1024 * 1024;

/** BadRequest is thrown for a request that cannot be turned into a Request; it is answered with 400. */
export class BadRequest extends Error {}

/** BodyTooLarge is the error a body stream fails with once it passes its limit; it is answered with 413. */
export class BodyTooLarge extends Error {}

/** BodyLimit tracks one request body against its limit. */
export interface BodyLimit {
  max: number;
  /** exceeded is set once the body is known to be over `max`. */
  exceeded: boolean;
}

/** originOf returns the origin for a Host header, or throws BadRequest if it is missing, empty or malformed. */
export function originOf(host: string | undefined): string {
  if (!host?.trim()) throw new BadRequest("missing Host header");
  try {
    const shape = /^([A-Za-z0-9._~-]+|\[[0-9A-Fa-f:.]+\])(:\d{1,5})?$/;
    if (shape.test(host)) return new URL(`http://${host}`).origin;
  } catch {
    // Falls through to the error below.
  }
  throw new BadRequest("malformed Host header");
}

/** limitedBody streams an incoming body, erroring once it passes the limit without buffering it. */
export function limitedBody(incoming: IncomingMessage, limit: BodyLimit): ReadableStream<Uint8Array> {
  const chunks = incoming[Symbol.asyncIterator]();
  let seen = 0;
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = (await chunks.next()) as IteratorResult<Uint8Array>;
      if (done) return controller.close();
      seen += value.byteLength;
      if (seen > limit.max) {
        limit.exceeded = true;
        return controller.error(new BodyTooLarge("request body too large"));
      }
      controller.enqueue(value);
    },
    cancel: () => void incoming.destroy(),
  });
}
