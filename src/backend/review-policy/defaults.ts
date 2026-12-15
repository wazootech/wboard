/**
 * The defaults every review policy starts from (#140). They are generic, so they fit any org's repositories, and the
 * always-human globs are a floor: an org can add to them but never remove one.
 */

/** DEFAULT_PAIRING has a different family review each writer: Fable reviews the others, and Opus reviews Fable. */
export const DEFAULT_PAIRING: Readonly<Record<string, string>> = Object.freeze({
  opus: "claude-fable-5-2",
  sonnet: "claude-fable-5-2",
  fable: "claude-opus-5-5",
  haiku: "claude-fable-5-2",
});

/**
 * SENSITIVE_WORDS marks a file or folder as always needing a person when its name contains one, at any depth and with
 * any extension. `auth` also covers `oauth`.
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
]);

/**
 * DEFAULT_ALWAYS_HUMAN is the code a person always reviews: CI and repository settings, what builds, deploys and
 * publishes, the instructions agents and reviewers read, and anything named after auth, secrets or money.
 */
export const DEFAULT_ALWAYS_HUMAN: readonly string[] = Object.freeze([
  ".github/**",
  "**/package.json",
  "**/*.lock",
  "**/package-lock.json",
  "**/bun.lock*",
  "**/pnpm-lock.yaml",
  "**/wrangler.*",
  "**/deno.json*",
  "scripts/**",
  "**/AGENTS.md",
  "**/CLAUDE.md",
  "renovate.json",
  ".gitleaksignore",
  ...SENSITIVE_WORDS.map((word) => `**/*${word}*`),
]);
