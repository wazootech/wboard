/**
 * lint_bun_free.ts fails on a Bun API in src/ outside src/worker: `Bun.`, `bun:`, or `from "bun"`. The CLI runs on Node.
 *
 * Run with `bun scripts/lint_bun_free.ts` from the repository root.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const BUN = new RegExp(
  [
    String.raw`(?<![\w$])Bun\s*\??\.`,
    String.raw`\btypeof\s+Bun\b`,
    String.raw`\bglobalThis\s*(?:\??\.\s*Bun\b|\[\s*["'\`]Bun["'\`])`,
    String.raw`["'\`]bun:`,
    String.raw`\b(?:from|import)\s*\(?\s*["'\`]bun["'\`]`,
  ].join("|"),
);

let violations = 0;
for (const entry of await readdir("src", { recursive: true })) {
  const path = join("src", entry).replaceAll("\\", "/");
  if (!SOURCE.test(entry) || path.startsWith("src/worker/")) continue;
  const lines = (await readFile(path, "utf8")).split("\n");
  lines.forEach((line, index) => {
    if (/^\s*(\/\/|\/?\*)/.test(line) || !BUN.test(line)) return;
    console.error(`${path}:${index + 1}: Bun API outside src/worker; use a node: module`);
    violations++;
  });
}

if (violations > 0) process.exitCode = 1;
else console.log("OK: no Bun APIs in src/ outside src/worker");
