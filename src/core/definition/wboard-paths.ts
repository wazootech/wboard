/**
 * WBOARD_ALWAYS_HUMAN is wboard's own part of DEFAULT_ALWAYS_HUMAN. It belongs in wboard's org policy, but no org stores
 * a review policy yet (#150), so it stays in the defaults until one can.
 */
export const WBOARD_ALWAYS_HUMAN: readonly string[] = Object.freeze([
  // Whole folders, so a new or moved file is covered from the start (#427).
  "src/agent/**",
  "src/backend/**",
  "src/factory/**",
  "src/github/**",
  "src/host/**",
  "src/hosted/**",
  "src/worker/**",
  "src/mcp/**",
  "src/presence/**",
  "src/web/**",
  // The commands and the config say who may start a session, where tokens go and what a host runs.
  "src/cli.ts",
  "src/cli/options.ts",
  "src/commands/**",
  "src/config/**",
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
  "src/core/attempt.ts",
  // The task ID behind a writer's branch, request checks, and what keeps one message from passing as another.
  "src/core/task.ts",
  "src/core/http/**",
  "src/core/message*.ts",
  // The factory files, the design contract and its glossary are merge policy, never auto-merge eligible (ARCHITECTURE.md section 9),
  // as are the tests of the gate, the evidence, the provider boundary and the GitHub client, and the test fixtures.
  "**/factory.yaml",
  "**/factory.yml",
  "docs/ARCHITECTURE.md",
  "docs/glossary.yml",
  "tests/verdict-*",
  "tests/__snapshots__/verdict-*.snap",
  "tests/seal-*",
  "tests/waiver-*",
  "tests/override-*",
  "tests/scm-*",
  "tests/github*",
  "tests/fixtures/**",
  "tests/app-review.test.ts",
  "tests/backfill*",
  "tests/card-evidence.test.ts",
  "tests/finding-meta.test.ts",
  "tests/retraction*",
  "tests/teams.test.ts",
  "**/cloud-sync.*",
  "**/managed-agents*",
]);
