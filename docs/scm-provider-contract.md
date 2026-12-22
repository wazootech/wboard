# Source-control provider contract

Types live in `src/core/scm/`. A provider lists every capability in `has` or `lacks` (with a reason). A fact is
`present`, `absent` (the provider has no such thing) or `unknown` (not read in full). Unknown never satisfies a gate;
`gateGaps` turns each gap into a named `HumanDecision`. #252 should link this file.

## Same primitive, two instances

| Field           | GitHub PR                                                  | Entire Trail (from launch coverage; unverified)                           |
| --------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------- |
| ref id          | PR number                                                  | trail ID                                                                  |
| pin.base / head | base and head SHAs                                         | the commits its checkpoints link to                                       |
| pin.patch       | null, or wboard's diff hash                                | null                                                                      |
| checks          | rollup plus required checks                                | present only if the adapter maps eval scores to pass or fail, else absent |
| review          | `reviewDecision`; absent with no rule                      | review score or approval if mapped, else absent                           |
| mergeable       | `mergeable` and `mergeable_state`; unknown while computing | absent                                                                    |

## GitHub

`src/github/` is the reference provider. `githubProvider` (`provider.ts`) composes its reads and writes; nothing calls
it yet. Today `githubWriteSide` (`review-settings.ts`) gives the review loop its writes, and `githubRepoReader`
(`repo-reader.ts`) its reads. `tests/github-boundary.test.ts` says which files may import `@/github/` or name GitHub's
hosts.

`GITHUB_PROFILE` has every capability. A credential's limits show in an answer, never as a changed profile:

| Write                                                                 | Credential                                                           | Without it    |
| --------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------- |
| `assign`                                                              | the person's token                                                   | `not_granted` |
| `merge`, pinned to the head the gate checked                          | the org's merge secret, kept in the adapter                          | `not_granted` |
| `access` for `push_branch`, `open_change`, `update_change`, `comment` | a fresh App token for one repository; asking for one grants all four | `not_granted` |

`access` refuses `merge` and `assign`. Reads use an App token, the merge secret, a read-only token or none.

| Fact or failure              | From GitHub                                                              |
| ---------------------------- | ------------------------------------------------------------------------ |
| checks                       | no checks, or all cancelled: absent; unreadable: unknown                 |
| required checks              | a count; unknown when unreadable                                         |
| review                       | not read with a single change: unknown; a listed one with none: absent   |
| mergeable                    | unknown while GitHub computes it; true only for a state wboard may merge |
| head modes                   | unknown unless the tree is read in full                                  |
| changed count, changed files | unknown when GitHub leaves it out or does not list every file            |
| 403, 429, 5xx, timeout       | usually thrown as `TransientError`, which callers retry                  |

Limits:

- A directory's refs are process-local and never stored; #250's registry replaces `transitionalDirectory`.
- `pollEvents` reads project sources only; a search source throws `CapabilityError`.
- `listWorkItems` pages by offset, so a list that changes between pages can skip an item.
- Listed changes have empty `messages`.
- Sign-in, org membership, teams, board config, App tokens and the board's own list reads stay GitHub-only.

## GitLab (from memory, not re-read)

- A merge request has a project-scoped `iid`; `WorkItemKind` and `ChangeRef.id` cover it.
- `diff_refs` give base and head, pipelines give checks, approval rules give reviews (absent when none are set).
- `detailed_merge_status` has a "checking" state that maps to unknown.
- Webhooks or the Events API fit `pollEvents`. Nothing needed a GitHub-only field.

## Entire Trails

- A trail groups intent, checkpoints and a rolled-up report scored by agent evals; its approvals do not replace GitHub's.
- The contract fits if an adapter maps a trail to `ChangeView` with `pin.patch` null and `review` and `mergeable` absent.
  A gate then raises `human.reviews.fact_absent` and `human.mergeability.fact_absent`.

## Could not verify

- Entire's API, trail IDs, events, whether a trail has base and head revisions or a merge step.
- Live GitLab docs. Both checks rest on public summaries and memory; a real adapter must re-map them (#245).
