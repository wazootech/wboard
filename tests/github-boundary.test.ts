import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";

/** Allowance is a place that may reach GitHub: an exact file, or a folder prefix ending in "/", or a "prefix*" stem. */
type Allowance = string;

/** IMPORT_ALLOWED lists where `@/github/` may be imported besides `src/github/`. It may only shrink. */
const IMPORT_ALLOWED: Allowance[] = [
  "src/cli.ts",
  "src/commands/",
  "src/worker/index.ts",
  "src/worker/board-object.ts",
  "src/hosted/board.ts",
];

/** API_ALLOWED lists where GitHub's hosts may appear in text besides `src/github/`. It may only shrink. */
const API_ALLOWED: Allowance[] = [
  "src/presence/auth.ts",
  "src/hosted/oauth.ts",
  "src/hosted/board-config.ts",
  "src/backend/managed-agents-vault.ts",
  // The board page links to and shortens pull request addresses in the browser; it calls no GitHub API.
  "src/web/page.html",
  // The settings page shows the signed-in person's avatar from github.com.
  "src/web/settings.html",
];

const IMPORT = /from\s*["']@\/github\/|import\s*\(\s*["']@\/github\/|import\s+["']@\/github\//;
// A link to wboard's own repository is help text, not a way into GitHub.
const API = /api\.github\.com|github\.com\/(?!wazootech\/wboard(?![\w.-]))/;

function matches(path: string, allowance: Allowance): boolean {
  if (allowance.endsWith("*")) return path.startsWith(allowance.slice(0, -1));
  return allowance.endsWith("/") ? path.startsWith(allowance) : path === allowance;
}

const sources = new Map<string, string>();
for (const entry of readdirSync("src", { recursive: true, encoding: "utf8" })) {
  // Every file counts, pages and styles too.
  if (statSync(`src/${entry}`).isDirectory()) continue;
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

test("a GitHub web address counts, and a link to wboard's own repository does not (#365)", () => {
  expect(API.test("https://github.com/${owner}/${repo}")).toBe(true);
  expect(API.test("see https://github.com/wazootech/wboard#get-started")).toBe(false);
  expect(API.test('href="https://github.com/wazootech/wboard"')).toBe(false);
  expect(API.test("https://github.com/wazootech/wboard-evil")).toBe(true);
});

test("the API rule reads every file under src/, not only TypeScript (#365)", () => {
  expect([...sources.keys()]).toContain("src/web/tokens.css");
});

test("every API allowance is still needed", () => {
  expect(check(API, API_ALLOWED).unused).toEqual([]);
});

test("src/github takes only types from src/backend (#365)", () => {
  const value = /^import (?!type )[^;]*?from "@\/backend\//m;
  const files = readdirSync("src/github").map((name) => `src/github/${name}`);
  expect(files.filter((path) => value.test(readFileSync(path, "utf8")))).toEqual([]);
});
