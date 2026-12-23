import { ourWords } from "@/backend/our-words.ts";
import { Said } from "@/core/scm/transient.ts";
/** NDJSON is the content type of a stream of JSON lines. */
export const NDJSON = "application/x-ndjson";

/** Words is what is said of a failure. */
export type Words = (error: unknown) => string;

/** ownWords says the error itself: right for a local server, which runs on the caller's own machine. */
export const ownWords: Words = (error) => (error instanceof Error ? error.message : String(error));

/** boardWords is what a hosted board's page says of a failure: wboard's own words, never a service's. */
export const boardWords: Words = (error) => ourWords(error, "the board could not be read; reload to try again");

/** streamLines answers with one JSON line per value `read` sends, ending with an `{"error": …}` line if it throws. */
export function streamLines<T>(read: (emit: (value: T) => void) => Promise<void>, words: Words = ownWords): Response {
  const bytes = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const line = (value: unknown) => controller.enqueue(bytes.encode(`${JSON.stringify(value)}\n`));
      try {
        await read(line);
      } catch (error) {
        line({ error: words(error) });
      }
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": NDJSON, "cache-control": "no-store" } });
}

/** readLines calls `onValue` with each JSON line of a response body as it arrives, throwing on an error line. */
export async function readLines(response: Response, onValue: (value: unknown) => void): Promise<void> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    text += decoder.decode(value, { stream: !done });
    const lines = text.split("\n");
    text = lines.pop() ?? "";
    for (const line of lines.filter(Boolean)) {
      const parsed = JSON.parse(line) as { error?: unknown };
      // streamLines wrote it, in wboard's words.
      if (typeof parsed?.error === "string") throw new Said(parsed.error);
      onValue(parsed);
    }
    if (done) return;
  }
}
