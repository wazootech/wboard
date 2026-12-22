/**
 * readLines splits a byte stream into lines at "\n" alone, as they arrive, and gives the last one at the end of input.
 * node:readline would also split at U+2028 and U+2029, which a JSON message carries unescaped.
 */
export async function* readLines(input: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  // The pieces of the line not yet ended, joined once, so a very long line costs its length only.
  let open: string[] = [];
  for await (const chunk of input) {
    const pieces = decoder.decode(chunk, { stream: true }).split("\n");
    const last = pieces.pop() ?? "";
    for (const piece of pieces) {
      yield open.join("") + piece;
      open = [];
    }
    open.push(last);
  }
  const rest = open.join("") + decoder.decode();
  if (rest) yield rest;
}
