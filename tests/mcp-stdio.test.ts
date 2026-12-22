import { expect, test } from "bun:test";
import { readLines } from "@/mcp/lines.ts";

async function read(chunks: Uint8Array[]): Promise<string[]> {
  async function* input() {
    yield* chunks;
  }
  const got: string[] = [];
  for await (const line of readLines(input())) got.push(line);
  return got;
}
const bytes = (text: string) => new TextEncoder().encode(text);

test("one line per message, however the bytes arrive", async () => {
  const text = `{"a":"é\u2028\u2029"}\n\n{"b":1}\n`;
  const whole = [`{"a":"é\u2028\u2029"}`, "", `{"b":1}`];
  expect(await read([bytes(text)])).toEqual(whole);
  expect(await read([...bytes(text)].map((byte) => Uint8Array.of(byte)))).toEqual(whole);
});

test("a very long line stays one line, and the last needs no newline", async () => {
  const long = "x".repeat(1_000_000);
  expect(await read([bytes(long.slice(0, 70_000)), bytes(long.slice(70_000))])).toEqual([long]);
  expect(await read([])).toEqual([]);
});
