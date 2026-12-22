import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { DEFAULT_ALWAYS_HUMAN } from "@/core/definition/defaults.ts";
import { matchesGlob } from "@/core/definition/glob.ts";

const root = join(import.meta.dir, "..");
const human = (path: string) => DEFAULT_ALWAYS_HUMAN.some((glob) => matchesGlob(path, glob));

/** SAFE is every source file that may merge with no person: the board and task shapes, and what prints them. */
const SAFE = ["activity", "alias", "board", "column", "delivery", "fetch", "merge", "next", "profile", "task-cache"]
  .map((name) => `src/core/${name}.ts`)
  .concat(["src/cli/help.ts", "src/cli/tasks.ts"])
  .concat(["events", "lines", "render", "text"].map((name) => `src/output/${name}.ts`));

test("every source file is protected or listed as safe (#427)", () => {
  const files = readdirSync(join(root, "src"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll("\\", "/"));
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
    "tests/backfill.test.ts",
    "tests/backfill-route.test.ts",
    "tests/backfill-links.test.ts",
    "tests/backfill-link-store.test.ts",
    "tests/teams.test.ts",
    "tests/app-review.test.ts",
    "src/host/run-prep.ts",
    "src/host/prompts.ts",
    "tests/github-boundary.test.ts",
    "tests/__snapshots__/verdict-reads.test.ts.snap",
    "tests/scm-fact.test.ts",
    "tests/waiver-withdraw.test.ts",
    "docs/ARCHITECTURE.md",
  ];
  expect(paths.filter((path) => !human(path))).toEqual([]);
});
