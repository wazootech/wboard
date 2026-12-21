/**
 * The defaults every review policy starts from (#140). They are generic, so they fit any org's repositories, and the
 * always-human globs are a floor: an org can add to them but never remove one.
 */

/**
 * DEFAULT_PAIRING has a different family review each writer. Opus reviews Sonnet, the default writer, which costs less
 * than a Fable review and leaves more room in a subscription's usage window; Fable reviews Opus and Haiku, and Opus
 * reviews Fable.
 */
export const DEFAULT_PAIRING: Readonly<Record<string, string>> = Object.freeze({
  opus: "claude-fable-5-2",
  sonnet: "claude-opus-5-5",
  fable: "claude-opus-5-5",
  haiku: "claude-fable-5-2",
});

/**
 * SENSITIVE_WORDS marks a file or folder as always needing a person when its name contains one, at any depth and with
 * any extension. `auth` also covers `oauth`, and `access` covers `message-access`.
 */
export const SENSITIVE_WORDS: readonly string[] = Object.freeze([
  "auth",
  "token",
  "secret",
  "vault",
  "payer",
  "session",
  "cookie",
  "crypto",
  "policy",
  "spend",
  "credential",
  "key",
  "role",
  "access",
  "paid",
]);

/**
 * DEFAULT_ALWAYS_HUMAN is the code a person always reviews: CI, hooks and repository settings, what builds, lints,
 * deploys and publishes, the instructions agents and reviewers read, the review gate's own tests and the code that
 * runs it, and anything named after auth, access, secrets or money.
 */
export const DEFAULT_ALWAYS_HUMAN: readonly string[] = Object.freeze([
  ".github/**",
  ".claude/**",
  ".agents/**",
  ".husky/**",
  ".vscode/**",
  ".devcontainer/**",
  "**/.cursor/**",
  "**/.cursorrules",
  "**/.windsurfrules",
  ".codex/**",
  "scripts/**",
  "tests/review-*",
  "**/package.json",
  "**/*.lock",
  "**/package-lock.json",
  "**/bun.lock*",
  "**/pnpm-lock.yaml",
  "**/wrangler.*",
  "**/deno.json*",
  "**/tsconfig*.json",
  "**/.oxlintrc*",
  "**/bunfig.toml",
  "**/.npmrc",
  "**/.node-version",
  "**/.tool-versions",
  "**/Dockerfile*",
  "**/.gitattributes",
  "**/.gitmodules",
  "**/AGENTS.md",
  "**/CLAUDE.md",
  "**/README.md",
  "**/renovate.json*",
  "**/.renovaterc*",
  "**/.gitleaks*",
  "**/CODEOWNERS",
  "**/.mcp.json",
  "**/GEMINI.md",
  "**/Makefile",
  "**/justfile",
  "**/docker-compose*",
  "**/npm-shrinkwrap.json",
  "**/pnpm-workspace.yaml",
  "**/jsr.json",
  "**/.nvmrc",
  "**/.gitignore",
  "**/compose.*",
  "**/GNUmakefile",
  "**/.env*",
  "**/.dev.vars*",
  "**/.prettierignore",
  "**/stryker.config.*",
  "**/.bun-version",
  "**/.yarnrc*",
  "**/SECURITY.md",
  "**/LICENSE*",
  "**/cloud-start.*",
  // The run registry, the orphan-delegation trigger and the spend read behind the budget ceiling. They were
  // `*session*` files before the rename (#290), so each is named to stay under the floor.
  "src/core/run.ts",
  "src/worker/runs.ts",
  "src/worker/waiver-*",
  "src/worker/runs-route.ts",
  "src/worker/run-tables.ts",
  "src/worker/run-update.ts",
  // The factory definition and the verdict and gate code are merge policy, never auto-merge eligible (ARCHITECTURE.md
  // section 9). The gate today lives under review-policy, which "policy" below already covers.
  "**/factory.yaml",
  "**/factory.yml",
  "src/core/verdict/**",
  "src/worker/review-*",
  "tests/verdict-*",
  "src/core/seal/**",
  "tests/seal-*",
  // wboard's own entry and GitHub client. They belong in wboard's org policy, but no org stores a review policy yet
  // (#150), so they stay here until one can.
  "src/worker/index.ts",
  "src/github/client.ts",
  // The own-change checks and the material a reviewer is shown, once under review-policy (#361).
  "src/core/scm/own-change.ts",
  "src/github/review-read.ts",
  "src/github/review-source.ts",
  // Which repository's facts are read, and what decides the CI state and the required checks (#362).
  "src/github/checks.ts",
  "src/github/directory.ts",
  // The merge call with its head pin, and the code that reads the merge secret and wires the credentials (#363).
  "src/github/merge.ts",
  "src/github/review-settings.ts",
  "**/cloud-sync.*",
  "**/managed-agents*",
  ...SENSITIVE_WORDS.map((word) => `**/*${word}*`),
]);
