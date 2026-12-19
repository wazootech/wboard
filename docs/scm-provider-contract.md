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
