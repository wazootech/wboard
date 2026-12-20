import { describe, expect, test } from "bun:test";
import { DEFAULT_ALWAYS_HUMAN, DEFAULT_PAIRING } from "@/backend/review-policy/defaults.ts";
import { matchesGlob } from "@/backend/review-policy/glob.ts";
import { DEFAULT_REVIEW_POLICY, parseReviewPolicy, type ReviewPolicy } from "@/backend/review-policy/policy.ts";
import { reviewerFor } from "@/backend/review-policy/pairing.ts";

const human = (path: string, globs: readonly string[] = DEFAULT_ALWAYS_HUMAN) =>
  globs.some((glob) => matchesGlob(path, glob));

describe("DEFAULT_ALWAYS_HUMAN", () => {
  // Each default with a path that only it covers, so dropping any one of them fails this test.
  const only: [string, string][] = [
    [".github/**", ".github/dependabot.yml"],
    [".claude/**", ".claude/settings.json"],
    [".agents/**", ".agents/skills/board/SKILL.md"],
    [".husky/**", ".husky/pre-commit"],
    ["scripts/**", "scripts/release.ts"],
    ["tests/review-*", "tests/review-gate.test.ts"],
    ["**/package.json", "apps/web/package.json"],
    ["**/*.lock", "Cargo.lock"],
    ["**/package-lock.json", "package-lock.json"],
    ["**/bun.lock*", "bun.lockb"],
    ["**/pnpm-lock.yaml", "pnpm-lock.yaml"],
    ["**/wrangler.*", "wrangler.jsonc"],
    ["**/deno.json*", "deno.jsonc"],
    ["**/tsconfig*.json", "tsconfig.build.json"],
    ["**/.oxlintrc*", ".oxlintrc.json"],
    ["**/bunfig.toml", "bunfig.toml"],
    ["**/.npmrc", ".npmrc"],
    ["**/.node-version", ".node-version"],
    ["**/.tool-versions", ".tool-versions"],
    ["**/Dockerfile*", "Dockerfile.dev"],
    ["**/.gitattributes", ".gitattributes"],
    ["**/.gitmodules", ".gitmodules"],
    ["**/AGENTS.md", "docs/AGENTS.md"],
    ["**/CLAUDE.md", "CLAUDE.md"],
    ["**/README.md", "README.md"],
    ["**/renovate.json*", "renovate.json5"],
    ["**/.renovaterc*", ".renovaterc"],
    ["**/.gitleaks*", ".gitleaks.toml"],
    [".vscode/**", ".vscode/tasks.json"],
    [".devcontainer/**", ".devcontainer/devcontainer.json"],
    ["**/.cursor/**", "apps/web/.cursor/rules/x.mdc"],
    ["**/.cursorrules", ".cursorrules"],
    ["**/.windsurfrules", "apps/web/.windsurfrules"],
    ["**/compose.*", "compose.yaml"],
    ["**/GNUmakefile", "GNUmakefile"],
    ["**/.env*", ".env.local"],
    ["**/.dev.vars*", ".dev.vars"],
    ["**/.prettierignore", ".prettierignore"],
    ["**/stryker.config.*", "stryker.config.json"],
    ["**/.bun-version", ".bun-version"],
    ["**/.yarnrc*", ".yarnrc.yml"],
    ["**/SECURITY.md", "SECURITY.md"],
    ["**/LICENSE*", "LICENSE"],
    [".codex/**", ".codex/config.toml"],
    ["**/CODEOWNERS", "docs/CODEOWNERS"],
    ["**/.mcp.json", ".mcp.json"],
    ["**/GEMINI.md", "GEMINI.md"],
    ["**/Makefile", "Makefile"],
    ["**/justfile", "justfile"],
    ["**/docker-compose*", "docker-compose.yml"],
    ["**/npm-shrinkwrap.json", "npm-shrinkwrap.json"],
    ["**/pnpm-workspace.yaml", "pnpm-workspace.yaml"],
    ["**/jsr.json", "jsr.json"],
    ["**/.nvmrc", ".nvmrc"],
    ["**/.gitignore", ".gitignore"],
    ["**/cloud-start.*", "src/worker/cloud-start.ts"],
    ["**/factory.yaml", "factory.yaml"],
    ["**/factory.yml", "apps/web/factory.yml"],
    ["src/core/verdict/**", "src/core/verdict/diff-hash.ts"],
    ["src/worker/review-*", "src/worker/review-act.ts"],
    ["tests/verdict-*", "tests/verdict-gate.test.ts"],
    ["src/core/seal/**", "src/core/seal/rollup.ts"],
    ["tests/seal-*", "tests/seal-rollup.test.ts"],
    ["src/worker/index.ts", "src/worker/index.ts"],
    ["src/github/client.ts", "src/github/client.ts"],
    ["**/cloud-sync.*", "src/worker/cloud-sync.ts"],
    ["**/managed-agents*", "src/backend/managed-agents.ts"],
    ["**/*auth*", "src/hosted/OAuth.ts"],
    ["**/*token*", "src/worker/mcp-tokens.ts"],
    ["**/*secret*", "lib/Secrets.py"],
    ["**/*vault*", "src/hosted/vault.ts"],
    ["**/*payer*", "src/backend/payer.ts"],
    ["**/*session*", "src/hosted/session.ts"],
    ["src/core/run.ts", "src/core/run.ts"],
    ["src/worker/runs.ts", "src/worker/runs.ts"],
    ["src/worker/waiver-*", "src/worker/waiver-store.ts"],
    ["src/worker/runs-route.ts", "src/worker/runs-route.ts"],
    ["src/worker/run-tables.ts", "src/worker/run-tables.ts"],
    ["src/worker/run-update.ts", "src/worker/run-update.ts"],
    ["**/*cookie*", "src/hosted/cookies.ts"],
    ["**/*crypto*", "src/hosted/crypto.ts"],
    ["src/core/scm/own-change.ts", "src/core/scm/own-change.ts"],
    ["src/github/review-read.ts", "src/github/review-read.ts"],
    ["src/github/review-source.ts", "src/github/review-source.ts"],
    ["src/github/checks.ts", "src/github/checks.ts"],
    ["src/github/directory.ts", "src/github/directory.ts"],
    ["src/github/merge.ts", "src/github/merge.ts"],
    ["src/github/review-settings.ts", "src/github/review-settings.ts"],
    ["**/*policy*", "src/backend/review-policy/gate.ts"],
    ["**/*spend*", "src/core/spend.ts"],
    ["**/*credential*", "app/credentials.rb"],
    ["**/*key*", "config/api_keys.yml"],
    ["**/*role*", "src/hosted/org-role.ts"],
    ["**/*access*", "src/worker/message-access.ts"],
    ["**/*paid*", "src/hosted/paid-start.ts"],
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
    for (const path of ["src/core/board.ts", "docs/guide.md", "src/web/view.ts"]) expect(human(path)).toBe(false);
  });

  test("covers the files round 2 and 3 found missed (#145)", () => {
    const round2 = ["tests/review-verdict.test.ts", "src/hosted/org-role.ts", "src/worker/message-access.ts"];
    const config = ["src/hosted/paid-start.ts", ".oxlintrc.json", "tsconfig.json", "bunfig.toml", "README.md"];
    const renovate = ["renovate.json5", ".renovaterc", ".gitleaks.toml", ".npmrc", ".claude/x.json", ".agents/a.md"];
    const round3 = [
      ".gitattributes",
      ".gitmodules",
      ".husky/pre-push",
      "Dockerfile",
      ".node-version",
      ".tool-versions",
    ];
    const runner = ["src/worker/cloud-sync.ts", "src/backend/managed-agents.ts", "src/backend/managed-agents-vault.ts"];
    for (const path of [...round2, ...config, ...renovate, ...round3, ...runner]) expect(human(path)).toBe(true);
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
      { pairing: { opus: "  " } },
      { pairing: { opus: "claude-fable-5-2", fable: "claude-fable-x" } },
      { pairing: { "gpt-5": " gpt-4o" } },
      { pairing: Object.assign(() => 0, { opus: "claude-fable-5-2" }) },
      Object.assign(() => 0, { autoMerge: true }),
    ];
    for (const body of bad) expect(parseReviewPolicy(body)).toBeUndefined();
    expect(parseReviewPolicy({ maxRounds: 5 })?.maxRounds).toBe(5);
    expect(parseReviewPolicy({ maxRounds: 1 })?.maxRounds).toBe(1);
    expect(parseReviewPolicy({ mechanism: "claude-approvals" })?.mechanism).toBe("claude-approvals");
    expect(parseReviewPolicy({ pairing: { opus: " m " } })?.pairing).toEqual({ opus: "m" });
  });
});

describe("reviewerFor", () => {
  test("pairs each writer family with a different reviewer", () => {
    const p = DEFAULT_REVIEW_POLICY;
    expect(["opus-5-5", "sonnet-5-5", "haiku-5-5", "fable-5-2"].map((m) => reviewerFor(`claude-${m}`, p))).toEqual([
      "claude-fable-5-2",
      "claude-opus-5-5",
      "claude-fable-5-2",
      "claude-opus-5-5",
    ]);
    expect(reviewerFor("CLAUDE-OPUS-5", p)).toBe("claude-fable-5-2");
  });

  test("prefers the longest family, and refuses an unknown model or the writer's own family", () => {
    const rules = (pairing: Record<string, string>): ReviewPolicy => ({ ...DEFAULT_REVIEW_POLICY, pairing });
    expect(reviewerFor("claude-opus-5-5", rules({ opus: "a-fable", "opus-5-5": "b-fable" }))).toBe("b-fable");
    expect(reviewerFor("gpt-6", DEFAULT_REVIEW_POLICY)).toBeUndefined();
    expect(reviewerFor("claude-zeta-1", rules({ zeta: "claude-fable-5-2" }))).toBeUndefined();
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

describe("parseReviewPolicy hardening (#145)", () => {
  test("ignores keys inherited from a prototype", () => {
    const inherited = Object.create({ autoMerge: true, deploys: true }) as object;
    expect(parseReviewPolicy(inherited)).toMatchObject({ autoMerge: false, deploys: false });
  });

  test("refuses pairing families that differ only in case, and same-vendor pairs outside Claude", () => {
    expect(parseReviewPolicy({ pairing: { Opus: "claude-fable-5-2", opus: "x-model" } })).toBeUndefined();
    const sameVendor = [
      { "gpt-5": "gpt-4o" },
      { "gemini-pro": "gemini-flash" },
      { o3: "o4-mini" },
      { "gpt-5": "o3" },
      { "openai/gpt-5": "gpt-4o" },
      { "gpt-5": "openai/o4-mini" },
      { opus: "claude-zeta-1" },
      { "claude-zeta": "claude-eta-2" },
      { "claude-zeta": "anthropic/claude-opus-5" },
      // #150: other names for one vendor, nested router prefixes, and IDs with no vendor word.
      { "gpt-5": "chatgpt-4o" },
      { "gpt-5": "azure/openai/gpt-4o" },
      { "4o": "gpt-4.1" },
      { "gpt-5": "openai-o3" },
      { "openrouter/openai/gpt-5": "azure/o4-mini" },
      { "gemini-pro": "vertex/google/gemini-flash" },
      { "4.1": "o3" },
      { "5-5": "claude-opus-4-8" },
    ];
    for (const pairing of sameVendor) expect(parseReviewPolicy({ pairing })).toBeUndefined();
    expect(
      parseReviewPolicy({ pairing: { "azure/openai/gpt-5": "claude-fable-5-2", "4o": "gemini-2" } }),
    ).toBeDefined();
    expect(parseReviewPolicy({ pairing: { gpt: "claude-fable-5-2", opus: "gpt-6" } })?.pairing).toEqual({
      gpt: "claude-fable-5-2",
      opus: "gpt-6",
    });
  });

  test("refuses slow, long, or misleading globs, and too many of them", () => {
    const bad = ["*a*a*a*a*a*a*a*a*b", "a".repeat(121), "x//y", "a|b", "src/**a", "***"];
    for (const glob of bad) expect(parseReviewPolicy({ alwaysHuman: [glob] })).toBeUndefined();
    expect(parseReviewPolicy({ alwaysHuman: ["*a*a*a*a*b", "a".repeat(120)] })).toBeDefined();
    // oxlint-disable-next-line no-sparse-arrays -- a sparse list is exactly what this refuses
    expect(parseReviewPolicy({ alwaysHuman: [, "docs"] })).toBeUndefined();
    const many = Array.from({ length: 101 }, (_, i) => `docs/${i}`);
    expect(parseReviewPolicy({ alwaysHuman: many })).toBeUndefined();
    expect(parseReviewPolicy({ alwaysHuman: many.slice(1) })).toBeDefined();
  });
});
