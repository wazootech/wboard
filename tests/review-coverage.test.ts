import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { DEFAULT_ALWAYS_HUMAN } from "@/backend/review-policy/defaults.ts";
import { matchesGlob } from "@/backend/review-policy/glob.ts";

const root = join(import.meta.dir, "..");
const human = (path: string) => DEFAULT_ALWAYS_HUMAN.some((glob) => matchesGlob(path, glob));

const under = (folder: string, names: string[]) => names.map((name) => `src/${folder}/${name}`);

/**
 * BOARD_READS is the files that only read the board from GitHub or print it. A mistake in one shows a wrong card, so
 * they may merge with no person. The test below keeps the gate, starts, signing, sign-in and storage from using them.
 */
const BOARD_READS = [
  ...under("commands", ["login-within.ts", "ls-watch.ts", "ls.ts", "next.ts", "watch.ts"]),
  ...under("github", ["paginate.ts", "parse.ts", "project.ts", "queries.ts", "reader.ts"]),
  ...under("github", ["refresh.ts", "sources.ts"]),
  ...under("presence", ["changes.ts", "holders.ts"]),
  ...under("web", ["favicon.svg", "text.d.ts"]),
];

/** SHOWS_BOARD is the protected files that show or list the board, so they use BOARD_READS. */
const SHOWS_BOARD = [
  "src/cli.ts",
  "src/commands/mcp.ts",
  "src/commands/web.ts",
  "src/github/list.ts",
  "src/hosted/board.ts",
  "src/web/assets.ts",
  "src/worker/board-object.ts",
];

/** SAFE is every source file that may merge with no person: the board and task reads, and what prints them. */
const SAFE = [
  ...BOARD_READS,
  ...under("cli", ["help.ts", "tasks.ts"]),
  ...under("core", ["activity.ts", "alias.ts", "board.ts", "column.ts", "delivery.ts", "fetch.ts", "merge.ts"]),
  ...under("core", ["next.ts", "profile.ts", "task-cache.ts"]),
  ...under("output", ["events.ts", "lines.ts", "render.ts", "text.ts"]),
];

const sources = readdirSync(join(root, "src"), { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll("\\", "/"));

test("every source file is protected or listed as safe (#427)", () => {
  expect(sources.filter((path) => !human(path)).sort()).toEqual([...SAFE].sort());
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
    "tests/github-client.test.ts",
    "src/cli.ts",
    "src/github/client.ts",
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

test("only the files that show or list the board use the board reads", () => {
  const users = sources.filter((path) => {
    if (SAFE.includes(path) || !path.endsWith(".ts")) return false;
    const text = readFileSync(join(root, path), "utf8");
    return BOARD_READS.some((read) => text.includes(`"@/${read.slice("src/".length)}"`));
  });
  expect(users.sort()).toEqual(SHOWS_BOARD);
});
