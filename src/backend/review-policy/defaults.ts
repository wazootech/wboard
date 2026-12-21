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
  // wboard's own code. It belongs in wboard's org policy, but no org stores a review policy yet (#150), so it stays
  // here until one can. Whole folders, so a new or moved file is covered from the start (#427).
  "src/backend/**",
  "src/factory/**",
  "src/github/**",
  "src/host/**",
  "src/hosted/**",
  "src/worker/**",
  // Definitions, delegations, the event log, provider facts, evidence, verdicts and how the host starts processes.
  "src/core/definition/**",
  "src/core/delegation/**",
  "src/core/log/**",
  "src/core/proc/**",
  "src/core/scm/**",
  "src/core/seal/**",
  "src/core/verdict/**",
  // The run record, its state and its events, and the claim behind a run.
  "src/core/run*.ts",
  "src/core/lifecycle.ts",
  "src/core/hold.ts",
  // The instructions a host is sent.
  "src/presence/run-wire*",
  // The factory files and the design contract are merge policy, never auto-merge eligible (ARCHITECTURE.md section 9),
  // as are the tests of the gate, the evidence, the provider boundary and the GitHub client.
  "**/factory.yaml",
  "**/factory.yml",
  "docs/ARCHITECTURE.md",
  "tests/verdict-*",
  "tests/seal-*",
  "tests/scm-*",
  "tests/github-*",
  "**/cloud-sync.*",
  "**/managed-agents*",
  ...SENSITIVE_WORDS.map((word) => `**/*${word}*`),
]);
