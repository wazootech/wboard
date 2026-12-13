/** NDJSON is the content type of a stream of JSON lines. */
export const NDJSON = "application/x-ndjson";

/** streamLines answers with one JSON line per value `read` sends, ending with an `{"error": …}` line if it throws. */
export function streamLines<T>(read: (emit: (value: T) => void) => Promise<void>): Response {
  const bytes = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const line = (value: unknown) => controller.enqueue(bytes.encode(`${JSON.stringify(value)}\n`));
      try {
        await read(line);
      } catch (error) {
        line({ error: error instanceof Error ? error.message : String(error) });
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
      if (typeof parsed?.error === "string") throw new Error(parsed.error);
      onValue(parsed);
    }
    if (done) return;
  }
}
