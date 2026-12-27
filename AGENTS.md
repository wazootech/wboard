# AGENTS.md

## Repository

`wazootech/wboard`: the `wboard` command, its hosted web view, and its presence server. See `README.md` for the design.

## Parent workspace rules

This repo lives in `repos/wboard/` of the Wazoo multi-repo workspace. The workspace root's
[`AGENTS.md`](https://github.com/wazootech/workspace/blob/main/AGENTS.md) applies, including code-health standards and
worktrees for all changes.

## Design

- GitHub is the source of truth for tasks. wboard stores presence and, hosted, a per-person cache of the tasks it read
  with that person's token, each session's spend (counts and model names only), and, per login, the time of their first
  check-in (`connected:<login>`, a hint for the Connect panel, so a rename only resets it); it writes only the assignee
  back to GitHub.
- wboard does not depend on wtop, and wtop does not depend on wboard.
- Transcripts and conversation text never leave the machine.
- Run programs with an argument array, never through a shell.
- Import across folders with the `@/` alias for `src/`, never `../`.
- After writing tests for the gate, seals or verdicts, run `bun run mutation --mutate src/core/seal/rollup.ts` on the
  source file you tested, and add tests for real gaps. For other code, name its tests in `MUTATION_TESTS`. It is slow, so
  it never runs in CI, and no score is required.
- The web view follows wazoo.dev's [`DESIGN.md`](https://github.com/wazootech/wazoo.dev/blob/main/DESIGN.md) and styles
  only with `--wz-*` tokens from the copied `src/web/tokens.css`, in compact density.
