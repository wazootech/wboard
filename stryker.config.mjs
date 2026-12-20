// Mutation tests: run by hand with `bun run mutation --mutate <file>` on files you wrote tests for, never in CI (#417).
export default {
  // This file does not exist on purpose: Stryker's tsconfig rewrite needs the typescript package, which this repository
  // does not install, and tsconfig.json has nothing to rewrite.
  tsconfigFile: "tsconfig.stryker-skip.json",
  testRunner: "command",
  commandRunner: {
    // The tests of the gate, seal and verdict code. Name others in MUTATION_TESTS when you mutate something else.
    command: `bun test --bail ${process.env.MUTATION_TESTS ?? "tests/seal- tests/verdict- tests/review-gate tests/card-evidence"}`,
  },
  coverageAnalysis: "off",
  mutate: [
    "src/backend/review-policy/gate.ts",
    "src/backend/review-policy/reviewer-evidence.ts",
    "src/core/seal/**/*.ts",
    "src/core/verdict/**/*.ts",
    "src/worker/seal-*.ts",
    "src/worker/verdict-*.ts",
  ],
  // This turns `i += 1` into `i -= 1`: a loop that fills a list then never ends, and can use up the machine's memory.
  mutator: { excludedMutations: ["AssignmentOperator"] },
  concurrency: 2,
  // Two runs at once are slower than the one Stryker times first, so a tight limit would count slow tests as caught.
  timeoutFactor: 5,
  reporters: ["clear-text", "json", "html"],
  thresholds: { break: null },
};
