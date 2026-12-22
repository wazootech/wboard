import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "@/config/load.ts";

const dir = mkdtempSync(join(tmpdir(), "wboard-yaml-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** load reads `lines` as a wboard.yml. */
function load(...lines: string[]) {
  const path = join(dir, "wboard.yml");
  writeFileSync(path, ["org: acme", "sources:", "  - search: org:acme is:issue", ...lines].join("\n"));
  return loadConfig(path).config;
}

test("wboard.yml reads as 0.1.1 read it: a repeated key keeps its last value", () => {
  expect(load("server: http://one", "server: http://two").server).toBe("http://two");
});

test("and `<<:` merges a map, under the keys written out", () => {
  const config = load("names: &names {status: Stage, priority: Rank}", "fields:", "  <<: *names", "  priority: P");
  expect(config.fields).toEqual({ status: "Stage", priority: "P" });
});
