# wboard architecture

Status: settled design for v1, December 17, 2026. This document is canonical
for settled design. GitHub issues are canonical for work status and scope.
Each issue links to the section of this document that it implements, and this
document cites the issue that owns each rule. When a decision changes, the
change lands here in the same pull request that changes the behavior, and the
superseded rule is struck rather than left standing. Deferred items name the
trigger that pulls them in. Nothing deferred is implied to exist.

wboard is a GitHub execution control plane. GitHub is the source of truth for
work items. wboard is the source of truth for execution provenance: who
authorized work, under what budget and policy, who or what ran it, what
evidence settled, and who decided the merge (#197, #195).

## 1. The v1 proof loop

Version 1 is one end-to-end proof loop, dogfooded on wboard itself: a GitHub
issue, then a thin self-delegation with snapshotted terms, then a run with
attempts, then a checkpoint seal, then a verdict by a non-author, then a
merge gate decision, all recorded on an append-only event log, with the payer
named and the budget capped (#197, #195).

A feature belongs in v1 only if the proof loop cannot run honestly without
it, or if deferring it would force a breaking change to records v1 already
writes. Honestly means no orphan runs, no verdict by the author, no spend
without a named payer, and no merge decision without a receipt (#197).

Version 1 ships when wboard has carried at least one real wboard issue
through the full loop on itself, including one failed or retried run and one
verdict that blocked or changed a merge, with the whole trail exportable from
the log (#197, #195). Automated review and auto-merge belong in the MVP
proof, including wboard merging and deploying itself, under the gate rules in
section 9 (#140).

Implementation follows the slice order recorded in #197, which breaks the
dependency cycle between the core issues. The order is profile identity,
then the log envelope, then delegation, then run and attempt, then retry,
then the definition stamp, then the Open Factory Spec import, then the
checkpoint seal, then the verdict, then the gate, and then the projection.
Each slice depends only on the slices before it and reserves the shape of
later slices rather than blocking on them. A cross-reference between issues
means composes with, and it is not a blocking dependency unless the
referencing issue explicitly lists it as blocking (#197).

## 2. Primitives and glossary

- **Profile.** The accountable person, keyed by an internal wboard-minted ID.
  External identities, starting with GitHub, link to the profile. The profile
  is never keyed by an external account ID. Vault entries, message-owner
  keys, delegator, grantor, payer owner, and countersigner fields all key on
  the person profile ID (#192).
- **Agent profile.** A descriptor of the executing agent, not a person key.
  It records the role the run acts in, such as writer, reviewer, fixer, or
  merger, together with the structured model identity where a model executes
  the run. Records name the accountable person profile, the run, and the
  agent profile as three separate facts (#192).
- **Delegation.** The primitive of accountability. One delegation covers one
  work item and records who authorized the work, under which budget, payer,
  permission ceiling, definition hash, and expiry (#192, #197).
- **Run.** The primitive of evidence. One leased, attributed, budgeted
  execution under a delegation. Every run belongs to a delegation, including
  thin implicit self-delegations created on manual Start. There are no orphan
  runs (#191, #192).
- **Attempt.** A sub-record inside a run for provider recovery, steering
  restart, or native-turn reissue before evidence settles. Attempt cost and
  evidence roll up to the run (#191).
- **Verdict.** A first-class review object bound to exact patch identity,
  which is the diff hash. Separation of duties compares distinct runs and
  distinct agent profiles, and the countersigner is a distinct person
  (#199).
- **Checkpoint seal.** The record that separates provider-completed from
  evidence-settled, scoped per repository, naming authored paths and capture
  status (#200).
- **Event log.** The per-org append-only record of metadata and content
  hashes. It is the source of truth for execution provenance, and views
  projected from it name their non-log inputs (#195).
- **Column.** Where a work item stands on the board, computed from GitHub
  state and presence. It replaces the older word stage, which is reserved
  for a declared workflow node (#189).
- **Activity.** What a holder reports doing, such as claimed or coding. It
  replaces the older word phase (#189).
- **Host.** The daemon on a person's machine that registers harnesses and
  launches local runs. It replaces the older word runner for that daemon
  (#190).
- **Runner.** Reserved for a sandbox or execution environment definition,
  matching the Open Factory Spec sense. It never names the local daemon
  (#190, #33).
- **Role.** A named definition of a kind of worker: prompt, model and
  harness selection, declared secret names, and defaults. It replaces the
  imported word worker in wboard's own vocabulary (#33, #196).
- **Workflow.** A declared graph of stages, transitions, and human gates. It
  replaces the imported word blueprint in wboard's own vocabulary. Executing
  workflows is deferred (section 13) (#33, #196).
- **Trigger.** A declared event, schedule, or webhook that starts work. It
  replaces the imported word automation. Triggers are deferred (section 13)
  (#33, #196).
- **Evaluator.** A measurement definition that scores runs. It replaces the
  imported word scorer. Evaluators are deferred, and measurement is never a
  merge gate (#33, #196, #199).
- **Harness.** The program a run executes in, such as Claude Code. The design
  is harness-agnostic and the v1 implementation is Claude only (#33).
- **Work item.** A GitHub issue or pull request. The bare word task is
  avoided in new records because it means different things in adjacent
  systems (#196).
- **Channel.** Derived from scope, never chosen by the sender. The system
  stamps channel from work item, delegation, or run, and labels carry sender
  intent (#198).
- **Board.** The org surface and command. The CLI shorthand is wb, and
  wboard remains the full name (#196).

There is no foreman primitive. Orchestration is deterministic runtime code.
A coordinator, if one ever exists, is a run under a delegation, and it may
only subdivide authority it was already granted inside a preauthorized
envelope. It can never widen authority, approve its own gates, or merge its
own work (#192, #33).

Runtime assumptions are stated as assumptions, never as promises. The
published CLI is Bun-only today, and Bun-only is the supported runtime for
v1. Node support is deferred work in #84, returning when a user or a
distribution channel needs the CLI on a machine without Bun, and no other
issue may assume Node support until then (#84, #196). The board runs on
Cloudflare with a Durable Object per org. Fitting Cloudflare's free plan was
true of the board, presence, and messages alone, and whether a self-hosted
org still fits once the indefinite event log, verdicts, seals, and receipts
share that Durable Object is an assumption to verify against real log
growth. The trigger to revisit it is the first self-hosted org approaching a
free-plan storage or request limit, and the docs state the assumption rather
than promise the free plan (#177, #195).

## 3. Identity

Every person record is keyed by an internal wboard-minted profile ID, with
GitHub as the first linked identity. This supersedes the December 13, 2026
decision that the GitHub account ID is the canonical person (#192).

Every external write records the accountable profile and the GitHub author
that performed it. By default the person piloting the board is the commit
author, with any involved bot recorded as co-author (#192).

Model identity is structured from day one. The agent profile and the role
carry vendor, family, and capability fields, and each run receipts the
resolved model slug
that actually executed. Fallback happens only down a predeclared ladder and
is disclosed on the receipt. An undeclared substitution is a deviation or a
superseding delegation, never a silent swap (#192, #191).

## 4. Delegation terms

One work item per delegation. An accountable person grants the delegation
inside the org-policy envelope. Spawn auto-drafts the terms, and a draft is
inert. It authorizes no run and no external write until the accountable
person confirms it, and the first external write is never what confirms it
(#192).

Manual Start creates a thin implicit self-delegation with budget and policy
snapshotted at grant time, and the Start click itself is the confirmation of
that self-delegation. Local and human work therefore carries the same record
shape as cloud work (#192, #191).

Default self-delegation terms are conservative org-policy defaults and are
never unlimited. Permissions are stored as orthogonal bits for edit, shell,
network, external write, and merge. Permission modes and autonomy tiers are
presets that resolve to those bits, never a second storage shape. Presets
default to edit in an isolated branch only. There is no Full-access default
(#192).

The cascade is an envelope, not a suggestion. Org policy is the envelope,
factory values are defaults inside it, and the person's choice is explicit.
Leaving org-paid requires logged approval at grant time. This supersedes the
older org-paid-default framing (#192, #194).

Pinning is a ceiling. Narrowing and revocation are always allowed, are
logged, and never supersede the delegation. Widening scope, budget, payer,
policy, or ceiling always requires a superseding delegation. Retraction cascades, immediately revokes write and
merge authority, and leaves past evidence intact. Retraction stops future
runs without erasing past runs (#192, #193).

The grant is an internal signed record, not a bearer token. Authority is
checked against the record, not against possession of a string. When a run
needs to act externally, the runtime mints scoped credentials per write
class from the record, and those credentials expire with the authority they
were minted under (#192).

## 5. Budget

Budget is reserved at grant time as an estimate and settled against actuals,
including the cost of failed attempts. At the hard ceiling the work parks as
waiting on a human instead of being killed mid-write or silently switched to
another payer. Unknown usage is recorded as unknown, never as zero (#192).

Every run names its payer. There is no spend without a named payer, and no
payer switch without a logged decision (#192, #195).

Cap precedence is most restrictive wins. Personal-key, session, and
delegation caps all apply at once, reservations count against every cap they
fall under, and a personal key is finitely capped like every other payer
(#192, #81).

## 6. External-write authority

Standing approval covers only reversible branch and pull request writes. One
named write-holder holds authority per write class within a delegation tree
at a time, so branch writes, pull request writes, and merges can be held by
different runs without any class having two holders. Handoffs of that
authority are logged (#192).

Changes to the factory definition, org policy, or workflow files are
approval-gated external writes and are never eligible for auto-merge (#33,
#140).

## 7. Runs, attempts, and holds

The run lifecycle states and completion semantics are defined once, in the
lifecycle table in #90. A run contains its attempts under one lease and one
fencing rule, and no other issue redefines those states (#90, #191).

wboard classifies attempts and runs from observed events, not from harness
self-report. Provider recovery, steering restart, and native-turn reissue
before evidence settlement are attempts inside a run. A retry after failure
or verdict, or any change to model, payer, definition, write scope, or
ceiling, is a new run (#191, #193).

Retries on unchanged terms are new runs under the same delegation. Changed
terms mean a superseding delegation. The delegation maximum counts write
runs, not attempts, so reviewer and fixer loops cannot retry forever and
read-only review does not consume the write budget (#193, #140).

Lease expiry ends the run as evidence. Resume is a new run under the same
delegation when terms are unchanged. Attach creates the run at attach time
with the pre-attach provenance gap flagged, and it is never backdated. Local
and human holds get real run records (#191).

The write lease is exclusive per work item. The reviewer holds a distinct
read-only lease. Hold is a distinct logged state that fences writes and
propagates to descendants without destroying resumable state. A human claim
fences author writes (#191).

Inherited evidence is trusted only while its evidence pointers, grade,
coverage, and sync state remain valid. Inherited hashes are listed in a
ratification receipt. Everything else is re-derived or explicitly overridden
(#191).

## 8. Retry reconciliation

External writes reconcile desired state against observed state using an
idempotency key scoped to source, action, and target. If wboard cannot prove
an external write landed, it records the uncertainty and requires approval
or compensation. It never blindly retries a write (#193).

## 9. Verdict and merge gate

Reviewer and fixer runs sit under the same parent delegation as the writer,
inside one accountability envelope and one budget, with capability-scoped
runs. The reviewer is read-only with no GitHub credential. The fixer is
write-bounded. Writer, reviewer, and merger are distinct runs with distinct
agent profiles. The accountable person may be the same person for all three,
which is the normal loop when one person presses Start, and that shared
person is recorded rather than treated as a separation failure. The
countersigner is the exception. A countersign for gate loosening must come
from a person distinct from the author run's accountable person and from the
owner asking for the loosening, and #199 owns that record (#140, #199,
#192).

Patch identity is the diff hash. The verdict binds to head SHA plus diff
hash plus definition hash, and to the checkpoint seal. Coverage, sync hash, derived staleness, a negative control,
evidence grade, and three-valued status are recorded on the verdict.
Formal-verification evidence is a recorded evidence kind, not a v1
requirement (#199, #200).

A provisional verdict is allowed, but merge stays blocked until the
checkpoint seal settles, with an explicit partial state per repository.
Waiving that block requires a signed superseding record. Same-family review
is recorded and marked weaker. A verdict carries across a rebase only when
patch identity is unchanged, with a superseding receipt linking old and new
base (#199, #200).

The merge gate decision is a logged, superseding record. A human override is
a superseding gate decision with a reason. Auto-merge is off by default.
Factory, policy, and workflow changes are never auto-merge eligible (#140).

## 10. Event log and projections

The per-org append-only event log is the source of truth for execution
provenance: delegation, run lifecycle, attempts, holds, narrowing,
checkpoints, verdicts, gate decisions, external writes, and spend. GitHub
remains the source of truth for the work item and pull request facts.
Presence, spend, and board are projections, and each projection names its
non-log inputs, such as the lease clock, heartbeats, and GitHub state,
together with the sequence cursor it reflects. Recorded delegation state and
run lifecycle transitions rebuild from the log alone, and current liveness
also needs the lease clock. Each event carries a previous-hash over metadata and
content hashes, forming a chain. Message body hashes are salted, with the
salt held beside the private body. Retention is indefinite by default, and
redaction happens only as a superseding tombstone. There is no delete or
rewrite path, and the log is exportable (#195).

The log stays lightweight. It carries metadata plus content hashes, not full
bodies. Dense session data stays with the session, and the hash ties the two
together and proves nothing changed. A future Vercel Board adapter mirrors
metadata only, never private bodies (#195, #198).

Decision records follow the same rule. A decision trail row records the
decision, the reason, the evidence, and the result, and correction happens
by supersession, not overwrite (#195).

Projections must be sound. Views cannot hide failed, stale, unchecked, or
doubt-bearing work from the accountable profile. Summaries report hidden
counts. Visibility may redact content, but it must not launder status, and
not checked never renders as holds (#195, #199).

Message bodies are private to participants by default, with board-visible
metadata. Visibility is a per-thread field, present and logged in v1.
Widening a thread to org-visible is deferred (section 13), and old bodies
stay fail-closed regardless (#198).

## 11. Factory definition and Open Factory Spec import

The factory definition lives in the repo as factory.yaml, versioned with the
code. The work item's repo definition governs. Org policy is hashed
separately as the envelope. Delegations and runs stamp both the source-file
hashes and the canonical resolved-definition hash (#33, #194).

The definition hash is pinned at delegation grant time. In-flight work
finishes under the version it was authorized under. Adopting a new version
is a superseding delegation, not a silent mutation (#194, #192).

wboard imports the Open Factory Spec as a thin layer, pinned to spec v0.2.0.
Version 1 parses and validates factory.yaml plus worker roles, maps them to
Start presets and defaults, and stamps the definition hash. It does not
execute blueprints, automations, runners, scorers, or benchmarks (#33).

Import fails closed on meaning-changing sections wboard will not execute:
blueprint, automations, spawnableBy beyond declared roles, a routing
foreman, and non-Claude workers while Claude-only stands. Only cosmetic
unknowns are warn-and-ignore, and ignored fields are recorded on the run
receipt (#33).

The foreman test is bare versus routing. A bare foreman, carrying only
identity, role, and defaults and referencing no blueprint, automation, or
routing rule, maps to a coordinator preset with no routing behavior, and the
receipt records that mapping. A foreman that references a blueprint, an
automation, or routing behavior fails closed with each reference named,
because a factory author who declared routing and received none has been
silently misled (#33).

Definition validity scope is stamped in v1 but not enforced. Capping grants
on validity expiry is deferred (section 13) (#194).

## 12. Secrets

The role declares secret names. The delegation grants a subset. The runtime
injects scoped credentials. Receipts record secret names and binding
identity, never values. The payer credential is a separate axis from tool
secrets (#192, #33).

## 13. Deferred, with triggers

Deferred does not mean undesigned. Each item reserves its shape now in IDs,
event types, and nullable fields, and enters when its trigger fires.

- Context-transfer receipt (#201). Trigger: the first real harness switch,
  fork, or coordinator context pass in production use.
- Per-thread org visibility widening (#198). Trigger: the first user who
  needs a thread readable org-wide, or the Vercel mirror spike.
- Labels, derived channel surfacing, and typed message kinds (#198).
  Trigger: the Vercel Board mirror adapter.
- Waiting-on-human decision objects. Version 1 derives the queue from
  events. Trigger: the first decision that needs expiry, escalation, or an
  asynchronous resolution packet.
- Coordinator child delegations (#192). Trigger: a coordinator run that
  genuinely needs to subdivide budget or scope.
- Triggers and automations (#33). Start stays manual. Trigger: the first
  standing automation someone wants running unattended, arriving with
  trigger receipts and template caps.
- Definition validity enforcement (#194). Trigger: the first model or
  harness upgrade under a pinned definition, or the second external org.
- A second harness as run executor, with capability declarations and
  weak-harness ceilings. Trigger: admitting Codex as an executor rather
  than a presence label.
- Imported or adopted session history. Trigger: onboarding a user with
  existing sessions they refuse to abandon. Accountability is prospective
  only whenever it lands.
- Formal checking as a grant gate. Trigger: the first definition complex
  enough that a human cannot eyeball orphan runs and gate reachability,
  starting with wboard's own lease, claim, and retry protocol.
- Vercel Board mirror adapter (#198). Trigger: the log stable in dogfooding
  and Vercel Board out of rapid experimental churn. It mirrors metadata
  only.
- Policy rule records, measurement evidence, shared-resource leases, and
  file-access evidence. Trigger: the first real user pain in each area.
- Host pinning as a delegation term (#190). Host origin is recorded as
  evidence in v1. Trigger: the first run that must execute on a named host.
- Parked runs waiting on predicates. Trigger: the first run that must wait
  on an external condition rather than a human.

## 14. Decision index

| Decision | Owner issue |
| --- | --- |
| Profile identity, internal IDs, GitHub first linked identity | #192 |
| One work item per delegation, accountable grantor, auto-drafted terms | #192 |
| Attempt versus run boundary | #191, #193 |
| Conservative default terms, orthogonal permission bits, no Full-access default | #192 |
| Org-policy envelope cascade, logged approval to leave org-paid | #192, #194 |
| Reserve then settle budget, park at hard ceiling, unknown never zero | #192 |
| Standing approval only for reversible writes, one write-holder per write class, signed record grant | #192 |
| Pinning as ceiling, narrowing never supersedes, widening always supersedes, retraction cascades | #192 |
| Run end, hold, attach, exclusive write lease, read-only reviewer lease | #191 |
| Append-only log truth, hash chain, salted body hashes, tombstone redaction | #195 |
| Governing factory.yaml, separate org-policy hash, dual hash stamps | #33, #194 |
| Fail closed on meaning-changing Open Factory Spec sections | #33 |
| Reviewer and fixer placement, write-run counting, auto-merge eligibility | #140, #193 |
| Secrets by name, granted subset, payer credential separate | #192 |
| Provisional verdict, merge blocked until seal settles, same-family marked weaker | #199, #200 |
| Projection soundness, hidden counts, no status laundering | #195 |
| Inherited evidence trusted by grade, coverage, and sync state | #191 |
| Idempotency-key reconciliation, uncertainty recorded, no blind retry | #193 |
| Structured model identity, disclosed fallback ladder | #192, #191 |
| Stage to column, phase to activity | #189 |
| Runner daemon to host, runner reserved for environments | #190 |
| Session record to run, local and human run records | #191 |
| Delegation object, no orphan runs | #192, #197 |
| Retry rules and maximum write runs | #193 |
| Definition identity and hash pinning | #194 |
| Event log and messaging shape | #195, #198 |
| Naming and vocabulary, wb shorthand | #196 |
| Verdict object, patch identity, separation of duties | #199 |
| Checkpoint evidence seal | #200 |
| Context-transfer receipt, deferred | #201 |
| Open Factory Spec thin import, pinned v0.2.0 | #33 |
| Automated review and auto-merge in the MVP proof | #140 |
| Bun-only CLI for v1, Node support deferred to its trigger | #84, #196 |
| Cloudflare free plan as a stated assumption, not a promise | #177 |
| Terminology sweep across older issues, stage, phase, and runner retired | #196, #189, #190 |

## 15. Maintenance rule

This document stays short enough to read instead of the issue set. A rule
that cannot be stated here in one or two sentences is not settled yet, and it
belongs in an issue as an open question with a named trigger. When an issue
and this document disagree, the disagreement is a bug in one of them, and it
is fixed in the open rather than worked around in code.
