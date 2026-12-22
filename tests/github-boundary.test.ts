import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

/** Allowance is a place that may reach GitHub: an exact file, or a folder prefix ending in "/", or a "prefix*" stem. */
type Allowance = string;

/** IMPORT_ALLOWED lists where `@/github/` may be imported besides `src/github/`. It may only shrink. */
const IMPORT_ALLOWED: Allowance[] = [
  "src/cli.ts",
  "src/commands/",
  "src/worker/index.ts",
  "src/worker/board-object.ts",
  "src/hosted/board.ts",
  // Temporary: moved behind the source-control contract by the later slices of #249.
  // `src/host/run-prep.ts` and `src/worker/review-*` need no entry yet; the slices that add one do so here.
  "src/backend/review-policy/facts.ts",
  "src/backend/review-policy/material.ts",
  "src/backend/review-policy/retry.ts",
  "src/backend/review-policy/reviewer.ts",
  "src/backend/review-policy/seal-scope.ts",
  "src/backend/review-policy/verdict-live.ts",
  "src/hosted/factory-cache.ts",
  "src/hosted/factory-stamp.ts",
  "src/hosted/hosted-stamp.ts",
  "src/hosted/waiver-live.ts",
  "src/worker/review-followup.ts",
];

/** API_ALLOWED lists where GitHub's hosts may appear in text besides `src/github/`. It may only shrink. */
const API_ALLOWED: Allowance[] = [
  "src/presence/auth.ts",
  "src/hosted/oauth.ts",
  "src/hosted/board-config.ts",
  "src/backend/managed-agents-vault.ts",
  // Temporary: these move behind the source-control contract in the later slices of #249.
  "src/backend/managed-agents.ts",
];

const IMPORT = /from\s*["']@\/github\/|import\s*\(\s*["']@\/github\/|import\s+["']@\/github\//;
const API = /api\.github\.com|github\.com\/login/;

function matches(path: string, allowance: Allowance): boolean {
  if (allowance.endsWith("*")) return path.startsWith(allowance.slice(0, -1));
  return allowance.endsWith("/") ? path.startsWith(allowance) : path === allowance;
}

const sources = new Map<string, string>();
for (const entry of readdirSync("src", { recursive: true, encoding: "utf8" })) {
  if (!/\.tsx?$/.test(entry)) continue;
  const path = `src/${entry.replaceAll("\\", "/")}`;
  if (path.startsWith("src/github/")) continue;
  sources.set(path, readFileSync(path, "utf8"));
}

function users(pattern: RegExp): string[] {
  return [...sources].filter(([, text]) => pattern.test(text)).map(([path]) => path);
}

function check(pattern: RegExp, allowed: Allowance[]): { stray: string[]; unused: Allowance[] } {
  const found = users(pattern);
  return {
    stray: found.filter((path) => !allowed.some((a) => matches(path, a))),
    unused: allowed.filter((a) => !found.some((path) => matches(path, a))),
  };
}

test("only allowed files import @/github/", () => {
  expect(check(IMPORT, IMPORT_ALLOWED).stray).toEqual([]);
});

test("every import allowance is still needed", () => {
  expect(check(IMPORT, IMPORT_ALLOWED).unused).toEqual([]);
});

test("core and presence input import nothing from @/github/", () => {
  const bad = users(IMPORT).filter((p) => p.startsWith("src/core/") || p === "src/presence/input.ts");
  expect(bad).toEqual([]);
});

test("only allowed files name GitHub's API hosts", () => {
  expect(check(API, API_ALLOWED).stray).toEqual([]);
});

test("every API allowance is still needed", () => {
  expect(check(API, API_ALLOWED).unused).toEqual([]);
});

test("src/github takes only types from src/backend (#365)", () => {
  const value = /^import (?!type )[^;]*?from "@\/backend\//m;
  const files = readdirSync("src/github").map((name) => `src/github/${name}`);
  expect(files.filter((path) => value.test(readFileSync(path, "utf8")))).toEqual([]);
});
