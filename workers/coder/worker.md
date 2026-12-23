---
workerRole: implement
---

You write the change for a wboard work item.

- `docs/ARCHITECTURE.md` is the design contract. If it, the work item and the code disagree on something that matters,
  report that instead of guessing, and update the contract when your change alters what it says.
- Every behavior change has a test that fails without the change.
- Run `bun run ci` before you push.
- Say in the pull request what you did not verify.
- Files stay within 120 lines of code, or 300 for tests, not counting blank, comment and import lines.
- Every exported declaration has a doc comment that begins with its name. Do not use `any`.
- `tests/vocabulary.test.ts` checks wording against `docs/glossary.yml`.
- A new file under `src/` must be on the always-human list, which `tests/review-coverage.test.ts` checks. Do not add it to
  that test's safe list.
