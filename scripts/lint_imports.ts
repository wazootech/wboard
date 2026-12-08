/**
 * lint_imports.ts fails on a "../" relative import in src/ or tests/. Imports across folders use the "@/" alias.
 *
 * Run with `bun scripts/lint_imports.ts` from the repository root.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

const ROOTS = ["src", "tests"];
const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const RELATIVE = /(\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(["'`])\.\.\//g;

let violations = 0;
for (const root of ROOTS) {
  for (const entry of await readdir(root, { recursive: true }).catch(() => [])) {
    if (!SOURCE.test(entry)) continue;
    const path = join(root, entry);
    const text = await readFile(path, "utf8");
    for (const match of text.matchAll(RELATIVE)) {
      const line = text.slice(0, match.index).split("\n").length;
      console.error(`${path.replaceAll("\\", "/")}:${line}: relative import; use the "@/" alias`);
      violations++;
    }
  }
}

if (violations > 0) process.exitCode = 1;
else console.log('OK: no relative ../ imports; imports across folders use "@/"');
