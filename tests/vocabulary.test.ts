import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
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
