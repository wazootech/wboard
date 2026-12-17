import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const PROSE = [
  "README.md",
  "src/cli",
  "src/commands",
  "src/config",
  "src/host",
  "src/hosted",
  "src/presence",
  "src/web",
  "src/worker",
  "scripts",
];
/** ALLOWED lines are the notes that explain the old name, the Open Factory Spec meaning, or the wire names. */
const ALLOWED = /old (name|command|key|wire)|alias|Open Factory Spec|\brunner:|wboard runner|wire name/i;
const SURFACES = ["README.md", "src/cli/help.ts", "src/web/page.html", "src/core", "src/output"];

/** The board projection is a column. "stage" is reserved for declared workflow nodes (#189). */
test("no board surface calls the board projection a stage", async () => {
  const files: string[] = [];
  for (const surface of SURFACES) {
    if (/\.\w+$/.test(surface)) files.push(surface);
    else for await (const file of new Bun.Glob("**/*.ts").scan(join(ROOT, surface))) files.push(join(surface, file));
  }
  const found = files.filter((file) => /\bstages?\b/i.test(readFileSync(join(ROOT, file), "utf8")));
  expect(found).toEqual([]);
});

/** "runner" names the Open Factory Spec's sandbox definition; the daemon is the host (#190). Only the wire names and notes about the old name may say it. */
test("no prose calls the daemon a runner", async () => {
  const files: string[] = [];
  for (const surface of PROSE) {
    if (/\.\w+$/.test(surface)) files.push(surface);
    else
      for await (const file of new Bun.Glob("**/*.{ts,html}").scan(join(ROOT, surface)))
        files.push(join(surface, file));
  }
  const found: string[] = [];
  for (const file of files) {
    const text = readFileSync(join(ROOT, file), "utf8");
    const lines = text.split("\n");
    lines.forEach((line, index) => {
      const prose = file.endsWith(".md")
        ? line
        : (line.match(/\/\*\*?.*|^\s*\*.*|\/\/.*|"[^"]* [^"]*"|`[^`]* [^`]*`/g) ?? []).join(" ");
      const stripped = prose.replace(/\/(v1|api)\/runners?|`runner`|\bsend runner\b/g, "");
      if (/\brunners?\b/i.test(stripped) && !ALLOWED.test(prose)) found.push(`${file}:${index + 1}`);
    });
  }
  expect(found).toEqual([]);
});
