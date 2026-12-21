import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { DEFAULT_ALWAYS_HUMAN } from "@/backend/review-policy/defaults.ts";
import { matchesGlob } from "@/backend/review-policy/glob.ts";

const root = join(import.meta.dir, "..");
const human = (path: string) => DEFAULT_ALWAYS_HUMAN.some((glob) => matchesGlob(path, glob));

/** SAFE is every file in the folders below that may merge with no person: the board and task reads. */
const SAFE = [
  "activity",
  "alias",
  "board",
  "column",
  "delivery",
  "fetch",
  "merge",
  "next",
  "profile",
  "task-cache",
].map((name) => `src/core/${name}.ts`);

test("every file the gate could rely on is protected or listed as safe (#427)", () => {
  const files = ["backend", "commands", "config", "core", "github", "mcp", "presence", "web", "worker"].flatMap(
    (folder) =>
      readdirSync(join(root, "src", folder), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll("\\", "/")),
  );
  expect(files.filter((path) => !human(path)).sort()).toEqual([...SAFE].sort());
});

test("the sensitive files outside those folders are protected (#427)", () => {
  const paths = [
    "src/factory/classify.ts",
    "src/hosted/factory-stamp.ts",
    "src/hosted/delegation-actions.ts",
    "src/hosted/run-settlement.ts",
    "src/hosted/index.ts",
    "src/presence/router.ts",
    "src/presence/runners.ts",
    "src/web/server.ts",
    "src/web/settings.html",
    "src/mcp/delegation-tool.ts",
    "src/config/parse.ts",
    "src/config/host.ts",
    "tests/fixtures/fake-github.ts",
    "tests/github.test.ts",
    "tests/teams.test.ts",
    "tests/app-review.test.ts",
    "src/host/run-prep.ts",
    "src/host/prompts.ts",
    "tests/github-boundary.test.ts",
    "tests/scm-fact.test.ts",
    "docs/ARCHITECTURE.md",
  ];
  expect(paths.filter((path) => !human(path))).toEqual([]);
});
