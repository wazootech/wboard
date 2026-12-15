import { describe, expect, test } from "bun:test";
import { DEFAULT_ALWAYS_HUMAN, DEFAULT_PAIRING } from "@/backend/review-policy/defaults.ts";
import { matchesGlob, normaliseGlob, unsafePath } from "@/backend/review-policy/glob.ts";
import {
  DEFAULT_REVIEW_POLICY,
  parseReviewPolicy,
  type ReviewPolicy,
  reviewerFor,
} from "@/backend/review-policy/policy.ts";

const human = (path: string, globs: readonly string[] = DEFAULT_ALWAYS_HUMAN) =>
  globs.some((glob) => matchesGlob(path, glob));

describe("globs", () => {
  test("** spans folders, * and ? stay within one, and a glob covers what is below it", () => {
    expect(matchesGlob(".github/workflows/ci.yml", ".github/**")).toBe(true);
    expect(matchesGlob("src/a.ts", "src/?.ts")).toBe(true);
    expect(matchesGlob("src/hosted/a.ts", "src/*.ts")).toBe(false);
    expect(matchesGlob("docs/a/b.md", "docs")).toBe(true);
    expect(matchesGlob("docsx/a.md", "docs")).toBe(false);
    expect(matchesGlob("x/src/a.ts", "src")).toBe(false);
    expect(matchesGlob("srcXa.ts", "src.a.ts")).toBe(false);
    expect(matchesGlob("AGENTS.md", "**/agents.md")).toBe(true);
  });

  test("normalises spellings people use, and refuses forms it cannot honour", () => {
    expect(["./x/**", "/x/**", "x/", "x", " x/**/**/ "].map(normaliseGlob)).toEqual(["x/**", "x/**", "x", "x", "x/**"]);
    expect(normaliseGlob("a/**/**/b")).toBe("a/**/b");
    for (const glob of ["", " ", "/", "{a,b}", "[ab]", "!x", "a\\b", "../x", "a/./b"])
      expect(normaliseGlob(glob)).toBeUndefined();
    expect(matchesGlob("anything.ts", "{a,b}")).toBe(true);
  });

  test("flags paths a glob might not see as written", () => {
    for (const path of ["", "/a", "a/../b", "./a", "a//b", "a\\b", undefined]) expect(unsafePath(path)).toBe(true);
    expect(unsafePath(".github/x.yml")).toBe(false);
  });
});

describe("DEFAULT_ALWAYS_HUMAN", () => {
  // Each default with a path that only it covers, so dropping any one of them fails this test.
  const only: [string, string][] = [
    [".github/**", ".github/dependabot.yml"],
    ["**/package.json", "apps/web/package.json"],
    ["**/*.lock", "Cargo.lock"],
    ["**/package-lock.json", "package-lock.json"],
    ["**/bun.lock*", "bun.lockb"],
    ["**/pnpm-lock.yaml", "pnpm-lock.yaml"],
    ["**/wrangler.*", "wrangler.jsonc"],
    ["**/deno.json*", "deno.jsonc"],
    ["scripts/**", "scripts/release.ts"],
    ["**/AGENTS.md", "docs/AGENTS.md"],
    ["**/CLAUDE.md", "CLAUDE.md"],
    ["renovate.json", "renovate.json"],
    [".gitleaksignore", ".gitleaksignore"],
    ["**/*auth*", "src/hosted/OAuth.ts"],
    ["**/*token*", "src/worker/mcp-tokens.ts"],
    ["**/*secret*", "lib/Secrets.py"],
    ["**/*vault*", "src/hosted/vault.ts"],
    ["**/*payer*", "src/backend/payer.ts"],
    ["**/*session*", "src/core/session.ts"],
    ["**/*cookie*", "src/hosted/cookies.ts"],
    ["**/*crypto*", "src/hosted/crypto.ts"],
    ["**/*policy*", "src/backend/review-policy/gate.ts"],
    ["**/*spend*", "src/core/spend.ts"],
    ["**/*credential*", "app/credentials.rb"],
    ["**/*key*", "config/api_keys.yml"],
  ];

  test("each default covers a path no other default does", () => {
    expect(only.map(([glob]) => glob).sort()).toEqual([...DEFAULT_ALWAYS_HUMAN].sort());
    for (const [glob, path] of only) expect(DEFAULT_ALWAYS_HUMAN.filter((g) => matchesGlob(path, g))).toEqual([glob]);
  });

  test("covers the files the first review found missed, and leaves ordinary code alone", () => {
    const missed = ["package.json", "bun.lock", "wrangler.jsonc", "scripts/check_package.ts", "AGENTS.md"];
    const more = ["renovate.json", ".gitleaksignore", "src/hosted/mcp-session.ts", "src/hosted/oauth.ts"];
    const real = [".github/CODEOWNERS", "src/presence/auth.ts", "src/worker/session-token.ts", "src/core/spend.ts"];
    for (const path of [...missed, ...more, ...real, "src/hosted/cookies.ts", "src/backend/org-policy.ts"])
      expect(human(path)).toBe(true);
    for (const path of ["src/core/board.ts", "README.md", "src/web/view.ts"]) expect(human(path)).toBe(false);
  });
});

describe("parseReviewPolicy", () => {
  test("fills missing fields with safe defaults", () => {
    expect(parseReviewPolicy({})).toEqual({ ...DEFAULT_REVIEW_POLICY, alwaysHuman: [...DEFAULT_ALWAYS_HUMAN] });
    expect(parseReviewPolicy({ autoMerge: true, maxRounds: 3 })).toMatchObject({ autoMerge: true, maxRounds: 3 });
    expect(parseReviewPolicy({ deploys: true })).toMatchObject({ autoMerge: false, deploys: true, publishes: false });
    expect(parseReviewPolicy({ publishes: true })).toMatchObject({ deploys: false, publishes: true });
  });

  test("adds the org's globs to the defaults, which it cannot remove", () => {
    const parsed = parseReviewPolicy({ mechanism: "custom", pairing: { " Opus ": "m" }, alwaysHuman: ["./docs/"] });
    expect(parsed).toMatchObject({ mechanism: "custom", pairing: { opus: "m" } });
    expect(parsed?.alwaysHuman).toEqual([...DEFAULT_ALWAYS_HUMAN, "docs"]);
    expect(parseReviewPolicy({ alwaysHuman: [] })?.alwaysHuman).toEqual([...DEFAULT_ALWAYS_HUMAN]);
    expect(parseReviewPolicy({ alwaysHuman: [".github/**"] })?.alwaysHuman).toEqual([...DEFAULT_ALWAYS_HUMAN]);
  });

  test("rejects unknown keys, nulls, and fields of the wrong shape", () => {
    const bad: unknown[] = [
      null,
      [],
      "x",
      { alwaysHumans: ["x"] },
      { __proto__: null, extra: 1 },
      JSON.parse('{"__proto__": {"autoMerge": true}}'),
      { mechanism: "robot" },
      { mechanism: null },
      { maxRounds: 0 },
      { maxRounds: 1.5 },
      { maxRounds: 6 },
      { maxRounds: null },
      { autoMerge: "yes" },
      { deploys: 1 },
      { publishes: null },
      { alwaysHuman: "a/**" },
      { alwaysHuman: null },
      { alwaysHuman: [""] },
      { alwaysHuman: ["{a,b}"] },
      { alwaysHuman: ["[ab]"] },
      { pairing: {} },
      { pairing: [] },
      { pairing: null },
      { pairing: { opus: 3 } },
      { pairing: { opus: "claude-opus-4-8" } },
      { pairing: { "opus-5": "claude-opus-4-8" } },
    ];
    for (const body of bad) expect(parseReviewPolicy(body)).toBeUndefined();
    expect(parseReviewPolicy({ maxRounds: 5 })?.maxRounds).toBe(5);
  });
});

describe("reviewerFor", () => {
  test("pairs each writer family with a different reviewer", () => {
    const p = DEFAULT_REVIEW_POLICY;
    expect(["opus-5-5", "sonnet-5-5", "haiku-5-5", "fable-5-2"].map((m) => reviewerFor(`claude-${m}`, p))).toEqual([
      "claude-fable-5-2",
      "claude-fable-5-2",
      "claude-fable-5-2",
      "claude-opus-5-5",
    ]);
    expect(reviewerFor("CLAUDE-OPUS-5", p)).toBe("claude-fable-5-2");
  });

  test("prefers the longest family, and refuses an unknown model or the writer's own family", () => {
    const rules = (pairing: Record<string, string>): ReviewPolicy => ({ ...DEFAULT_REVIEW_POLICY, pairing });
    expect(reviewerFor("claude-opus-5-5", rules({ opus: "a-fable", "opus-5-5": "b-fable" }))).toBe("b-fable");
    expect(reviewerFor("gpt-6", DEFAULT_REVIEW_POLICY)).toBeUndefined();
    expect(reviewerFor("claude-opus-5-5", rules({ claude: "claude-fable-5-2" }))).toBeUndefined();
    expect(reviewerFor("claude-opus-5-5", rules({ "5-5": "claude-opus-4-8" }))).toBeUndefined();
  });

  test("the defaults cannot be changed by a caller", () => {
    expect(Object.isFrozen(DEFAULT_PAIRING) && Object.isFrozen(DEFAULT_ALWAYS_HUMAN)).toBe(true);
    const parsed = parseReviewPolicy({}) as ReviewPolicy;
    expect(parsed.pairing).not.toBe(DEFAULT_PAIRING);
    expect(Object.isFrozen(DEFAULT_REVIEW_POLICY)).toBe(true);
  });
});
