# wboard architecture

Status: settled design for v1, December 17, 2026. This document is canonical for settled design.
GitHub issues are canonical for work status and scope. When a decision changes, the change lands
here in the same pull request that changes the behavior, and the superseded rule is struck rather
than left standing. Deferred items name the trigger that pulls them in, and nothing deferred is
implied to exist. This document states invariants concisely, and where an enumerated value list is
long, the owning issue owns the enumeration and this document says so.

wboard is an execution control plane for source-controlled work. The source-control provider is the
source of truth for source-control facts: repositories, work items, changes, revisions, reviews,
checks and merges. wboard is the source of truth for execution facts: profiles, delegations, runs,
verdicts, spend, leases and gate decisions, which is execution provenance: who authorized work,
under what budget and policy, who or what ran it, what evidence settled, and who decided the merge
(#197, #195). GitHub is the reference implementation and the only provider in v1 (#245). The
reference types, the provider contract and GitHub behind that contract define the provider boundary
(#247, #248, #249; see `docs/scm-provider-contract.md`). A new
record carries a canonical reference, where it has one, beside the older name or ID: events,
verdicts and delegations a work item reference, which includes the repository; verdicts a change
reference too; seals and waivers repository references only. Each is written only when the registry
bears the name out. New runs and spend rows name their person by a linked identity (profile,
provider and account) when the person has a profile. Revisions are still keyed by Git SHA, and a
person's lease is keyed by the `owner/repo#123` name they typed; only a run's lease also carries a
repository ID. Older records stay readable and are never rewritten, and an account ID on a record
with no identity is a GitHub one (#250).

## 1. The v1 proof loop

Version 1 is one end-to-end proof loop, dogfooded on wboard itself: a GitHub issue, then a thin
self-delegation whose terms are shown before the Start click that grants it, then a run with
attempts, then a checkpoint seal, then a verdict by a non-author, then a merge gate decision, all on
an append-only event log, with the payer named and the budget capped (#197,
#195, #192). A feature belongs in v1 only if the proof loop cannot run honestly without it,
or if deferring it would force a breaking change to records v1 already writes. Honestly means no
orphan runs, author verdicts, unnamed payers, or receiptless merges (#197).

Version 1 ships when wboard has carried at least one real wboard issue through the full loop on
itself, including one failed or retried run and one verdict that blocked or changed a merge, with
the whole trail exportable from the log (#197, #195). Automated review and auto-merge belong in the
MVP proof, including wboard merging and deploying itself, under the gate rules and proof
preconditions in section 9 (#140, #157).

Implementation follows the slice order in #197: profile identity, then the log envelope, then
delegation, then run and attempt, then retry, then the definition stamp, then the Open Factory Spec
import, then the checkpoint seal, then the verdict, then the gate, and then the projection. Each
slice depends only on earlier slices and reserves later shapes. A cross-reference means composes
with, not blocking, unless explicitly listed as blocking (#197).

## 2. Primitives and glossary

The terms, their definitions, the words to avoid, and the map from outside terms are in
[`glossary.yml`](glossary.yml), the one source for each. `tests/vocabulary.test.ts` reads it.

There is no foreman primitive, and orchestration is deterministic runtime code. A coordinator, if
one exists, is a run under a delegation, may only subdivide granted authority, and can never widen
authority, approve its own gates, or merge its own work (#192, #33).

Runtime assumptions are stated as assumptions, never as promises. Node support is part of
version 1: the published CLI and the host run on Node and on Bun, which remains a supported
runtime and the development toolchain. Shared and core code is written against Node APIs and web
standards as the common denominator, with no Bun-only APIs outside a named adapter, so wboard stays
cross-compatible across JavaScript runtimes and Deno works where that discipline makes it free,
with no separate Deno target or CI gate. Node support is owned by #84. The board runs on Cloudflare with
a Durable Object per org. Fitting the free plan was true of board, presence, and messages alone, and
whether a self-hosted org still fits with the indefinite event log, verdicts, seals, and receipts in
that Durable Object is an assumption to verify against real log growth, revisited at the first
self-hosted org approaching a free-plan limit (#177,
#195).

## 3. Identity and model identity

Every person record is keyed by an internal wboard-minted profile ID, with GitHub as the first
linked identity, superseding the December 13, 2026 decision that the GitHub account ID is the
canonical person. Identity migration, including vault and message-owner key migration, is v1 work,
and only linked identities beyond GitHub are deferred (#192, #197). Leases store the holder profile
ID at claim time rather than resolving a login at send time, so a renamed or retaken GitHub login
cannot reach the previous holder's inbox or lease (#185). Every external write records the
accountable profile and the GitHub author, and by default the person piloting the board is the
commit author with any involved bot as co-author (#192).

Model identity is structured from day one. The agent profile and role carry vendor, family, and
capability fields, the delegation snapshots the structured identity it authorized, and each run
receipts the resolved model slug that actually executed. Fallback follows only a ladder declared
before the run starts, with every step disclosed on the receipt with its reason. A vendor exclusion
declared by org policy or the delegation is checked against the structured vendor field at grant
time and again when a fallback step would cross it. An undeclared substitution is a recorded
deviation, or it requires a superseding delegation before the substituted run may write, and it is
never a silent swap (#192, #191).

## 4. Delegation terms

One work item per delegation, in one repository write scope. Predicate scope is out of v1. An
accountable person grants the delegation inside the org-policy envelope, and org policy never grants
by itself. A write outside the delegation repository scope is refused rather than absorbed, and work
in a second repository needs its own delegation (#192).

Manual Start shows the terms before the click, including the work item, payer, budget ceiling,
expiry, maximum write-run count, and permission preset with its bits. The Start click, with those
terms shown, is the accountable grant of the thin self-delegation and records who clicked and when.
Nothing about the grant is implicit, there is no silent grant before the click, and there is no
separate confirmation step after a normal Start (#192,
#191). Spawn auto-drafts the terms, and a draft is inert: it holds no lease, reserves no
spend, mints no credential, creates no run, and authorizes no external write. Confirming the draft
on the Start or spawn confirmation surface, with terms shown, is the grant event, and only then may
a run be created, a lease acquired, spend reserved, or a credential minted. The first external write
never confirms a draft, and a write attempted under an unconfirmed draft is refused and recorded
while the draft remains a draft (#192).

A batch Start creates one delegation per work item. The confirmation surface shows each delegation's
terms and the aggregate budget reserved across the batch before the confirming click, and
reservations are checked against monthly caps in aggregate. There is no batch delegation and no
shared ceiling. Cancelling a queued item releases its reservation, and narrowing one delegation does
not narrow others (#192, #42).

Default terms are conservative org-policy defaults, never unlimited, with finite budget cap, expiry,
and maximum write-run count snapshotted at grant. Permissions are stored as orthogonal bits for
edit, shell, network, external write, and merge, and the bits are the terms. A mode is a named
preset mapping to one exact bit set, never a second storage shape (#192).

| Preset     | Edit | Shell | Network | External write | Merge |
| ---------- | ---- | ----- | ------- | -------------- | ----- |
| observe    | no   | no    | no      | no             | no    |
| edit       | yes  | no    | no      | no             | no    |
| supervised | yes  | no    | no      | yes            | no    |
| autonomous | yes  | yes   | yes     | yes            | yes   |

The default preset follows the work and is shown in the terms either way. A Start expected to open a
pull request defaults to supervised, edit-only work defaults to edit, and review or verification
defaults to observe. There is no Full-access default, and autonomous requires an explicit choice
inside the envelope and still does not waive verdict and gate rules. A bit set matching no preset is
stored as its bits with a custom label listing the bits, and no surface may relabel it with a preset
name it does not exactly match. Shell and network are granted by adding their bits to the shown
terms at grant, and adding a bit after grant is widening (#192).

The ceiling is a bit set ceiling, and a requested preset or bit set is allowed exactly when its bits
are a subset of the ceiling bits. The default ceiling is the supervised bit set unless org policy
names a lower ceiling. A child ceiling carrying a bit the parent lacks is invalid at grant. A
harness that cannot enforce a requested preset falls back to the largest supported preset whose bits
are a subset of the requested bits, or to observe, with the narrowing and its actor recorded on the
attempt, and missing modes are never emulated upward. Attempts snapshot the requested preset, the
effective preset or custom bit set, and the bits in force (#192, #191). Autonomy tier and
reversibility class are derived labels computed from the granted bits and authorized write classes,
never stored terms. The autonomy label is the preset name on an exact match and a custom label
listing the bits otherwise, the reversibility label is computed per write class, and a cached label
disagreeing with the bits is a display bug (#192).

The cascade is an envelope, not a suggestion. Org policy is the envelope, factory and worker values
are defaults inside it, and person and one-run choices are explicit and recorded. A value outside
the envelope is refused at grant with the envelope term named, never clamped silently. Resolved
values are snapshotted with the layer each came from. Leaving org-paid requires logged approval at
grant naming who approved it and why, superseding the older org-paid-default framing (#192, #194).

Pinning is a ceiling, and terms never widen in place. Narrowing any term, including reducing budget,
shortening expiry, removing bits, shrinking scope, lowering the maximum write-run count or round
cap, or restricting the model policy to a subset, takes effect immediately, is logged with who and
when, and never supersedes. Narrowing binds the next attempt and next minted credential, and an
in-flight run is fenced from writes the narrowed terms no longer authorize. Widening any term,
including raising budget, extending expiry, adding a bit, expanding scope, raising the maximum or
round cap, adding a model or family, loosening the exit predicate, or moving to a payer outside the
approved terms, always requires a superseding delegation linking the one it replaces, with the #199
countersign rule where the widening loosens a gate (after v1; trigger: a
second reviewer profile; #192, #193, #199).

Retraction is the emergency stop across the tree. It revokes write and merge authority at once,
invalidates minted credentials for future writes, refuses new runs and reservations, and signals
in-flight runs to stop at the next checkpoint. No queued write lands after retraction, and a landed
write stays landed and labelled as produced under a retracted delegation. Spend already incurred
settles, the unused reservation remainder is released, and evidence, pull requests, verdicts, and
the retraction record remain readable. Expiry refuses new runs, reservations, and credentials after
the expiry time without retroactively revoking landed writes (#192).

The grant is an internal signed record, not a bearer token. Nothing presented externally authorizes
anything, including a delegation identifier, a copy of the record, an agent profile, or a credential
minted for another run or class. When a write needs a credential, the runtime mints a short-lived
scoped credential per write class, bound to the delegation, named holder run, class, scope, fencing
epoch where a lease applies, and an expiry no later than the delegation expiry. Minting order is
input validation first, delegator authorization second, and scope checks against write scope,
budget, and ceiling third, and only then minting. Attenuation is a term rule: a child delegation may
only carry a subset of parent terms, and no credential under it may exceed them. Transport resume
re-authenticates and re-checks that the delegation is confirmed, unexpired, and unretracted and that
the run still holds its lease and fencing epoch before bytes flow. Resume reuses no authorization
artifact and creates no run, attempt, or retry record (#192).

## 5. Budget

Budget is reserved at grant as an estimate and settled against actuals, including failed runs.
Settlement replaces the reservation with actual cost in every counter it touched, releases the
unused remainder, and records any overrun with its cause. At the hard ceiling work parks as waiting
on a human with the binding limit named, never killed mid-write and never silently switched to
another payer, and the parked record names the decision required: supersede with a larger budget,
narrow, or retract (#192). Every run names its payer, and there is no spend without a named payer
and no payer switch without a logged decision (#192).

A fallback payer chain is an ordered delegation term named in advance, never improvised at failure.
Where any step leaves org-paid or changes who pays, the chain requires logged approval at grant, and
on a self-delegation the accountable person is the recorded approver inside the envelope. Each
fallback event is logged with payer from, payer to, trigger, and the reservation or settlement
affected. Falling back raises no ceiling or cap, and the most restrictive limit is recomputed under
the new payer before further reservation. With no approved chain, the delegation parks instead of
switching payer (#192).

Cap precedence is most restrictive wins among the delegation ceiling, the run cap, the person
monthly cap, the org monthly cap, and any bucket rate limit. A reservation counts against the
ceiling, run cap, and applicable monthly caps at reservation time, and reaching any limit parks
the delegation with the binding limit named (#192, #81). A personal key is exempt from org caps and
remains bounded by the finite ceiling, run cap, and any person monthly cap the person chose,
enforced exactly as org-funded limits are. Org-funded spend counts against both monthly caps, and
the ceiling is finite in every case (#192, #81). The delegation ceiling is the run-cap
mechanism, so the configured per-run cap is the default ceiling stamped at grant. Defaults when
unset are $5 per run and $20 per person per month with no organization cap, and wazootech sets
its organization cap at $90. Refusals say why and what to do (#81).

Buckets are pacing sub-limits inside the ceiling, spent in a declared order. A refill restores rate
allowance only, and settled spend plus outstanding reservations never exceeds the ceiling however
many refills occur. Bucket depletion is a waiting state with a wake time, not a failure, and
consumes no write run (#192, #193). Unknown usage records as unknown, never zero, and does not
release its reservation as though nothing was spent. A total including unknown usage states the
known subtotal and the count of runs with unknown usage and never presents the subtotal
as exact. Spend stamps the price-table version used, and child spend rolls up to the parent without
double-counting (#192, #195).

## 6. External-write authority

Write classes cover at least reversible branch and pull request writes, merge, deploy or publish,
force-push and other history rewriting, deleting production data, and sending external messages.
Exactly one named holder run exists per write class per delegation tree at a time, and different
classes may name different holders, so the writer or fixer holds the branch and pull request class
while writing and the merger holds the merge class while merging. Handoffs are logged, and a
non-holder write is refused with the class and current holder named (#192).

Standing approval covers only reversible branch and pull request writes inside scope where the
external write bit is granted. Irreversible classes need per-write approval or the named bit for
that class plus a passing verdict where a verdict applies. Approval never becomes ambient descendant
authority (#192). Workers are credential-less for external writes. The runtime acts for the named
holder run, minting and using the per-class credential on its behalf and recording the accountable
profile and GitHub author on every write, and no hosted session holds an ambient pilot token
spendable outside the holder rule (#192).

Changes to the factory definition, org policy, merge policy, or workflow files are approval-gated
writes and are never auto-merge eligible, regardless of verdict, checks, or org opt-in. An agent
must never merge its own authority expansion, and that exclusion is a gate boundary no org can
configure away in v1. Such changes route to a person, recorded as a gate decision (#33, #140).

## 7. Runs, attempts, leases, and holds

A run carries four separate axes no surface collapses into one status word: lifecycle state, holder
activity, settlement milestones, and termination reason. Waiting on a human is the delegation park
state and the wait reason on the affected run, not a lifecycle state (#191,
#90, #192). The lifecycle states are starting, running, waiting, paused, hold, completed,
failed, stopped, and lost, with completed, failed, stopped, and lost terminal and never
transitioning again. Issue #90 owns the lifecycle table and allowed transitions, and no other issue
redefines them. Settlement states are pending, provider_completed, evidence_settled, and
settlement_failed, carried beside the lifecycle state, and evidence may settle after the lifecycle
state is terminal (#90, #191, #200). Blocked is holder-reported activity with a required reason
while the lifecycle state remains running or waiting and the lease keeps renewing, shown as a
separate fact from lifecycle state (#79,
#90, #191).

wboard classifies attempts and runs from observed events and settlement state, not harness
self-report, which is evidence only. Provider recovery, steering restart, and native-turn reissue
before settlement are attempts, so a run may span many harness sessions across attempts. Local and
human holds get a run record and an initial attempt only once section 13 defers them in. An in-policy model or mode swap
binds to the next attempt with the pending change visible. A retry after failure or verdict is a new
run, a narrowed retry stays under the same delegation, and only a widened retry needs a superseding
delegation (#191, #193, #192).

The maximum counts write runs only: writer, fixer, write-holding human or local (once section 13 defers
their run records in), write-taking resume, and stuck replacement runs. The slot is reserved atomically at creation and stays counted
however the run ends. Reviewer and read-only runs, attempts, transport resume, and waiting states
with no run started, including bucket depletion and budget parking, do not count. At the maximum, no
further write run starts until a human gate decision is recorded and any added runs come by
superseding delegation, without invalidating verdicts already produced (#193). The review round cap
bounds reviews per pull request and the maximum bounds write runs per delegation; the two share no
counter. With the default round cap of two, a loop is a writer and one fixer, because the gate sends a
still-open round at the cap to a person. The default maximum of three leaves one slot for a retry.
Whichever cap binds first stops the loop, and delegation detail and the gate record name the binding
cap (#193, #140).

A retry links to the run it follows: `retryOf` on the run, set at reservation to the latest ended writer
under the same delegation. A fixer is not a retry, and a reviewer has no link, except a host reviewer restarted once after its host never took it (#374). The reason on the link is
the predecessor's own termination reason, derived on read and never stored, and a delegation's spend lists
`retries` as `{ run, retryOf, reason }`. A Start on a work item with an open delegation continues under it;
a widening needs a superseding delegation; expiry and retraction end authority, and the next Start grants
a new delegation (#301).

The slot is the run's row: the count is read from the rows, never stored, and a delegation parks (binding
`write-runs`) on a write run attempted past the maximum, not when the count merely reaches it, so the last
writer's reviewer still starts.

The write lease is exclusive per work item, enforced by a fencing token that increases monotonically
with every lease grant, transfer, stuck replacement, and human claim. Writes that matter, including
branch pushes, pull request writes, external posts, and verdict production, check the current token,
and a stale-token write is refused and changes nothing. Branch writes also use force-with-lease
pinned to the last pushed SHA, and an unexpected push means stop and report (#191). A transfer ends
or fences the prior run before the new holder writes, never leaving two unfenced writers. A stuck
replacement acquires a higher token before writing and fences the replaced run even while it is
still live. A fenced run never regains authority by resuming, because resume is a new run acquiring
the lease and a new token. Lease expiry ends a silent run as lost, ended by lease expiry with
failure reason lease_expired, never as completed. Adapter completion or explicit release claiming
completion ends a run as completed, and release without that claim ends it as stopped (#191, #90).

A human claim is a lease transfer that increases the token and fences author writes at once. A
writing human holds the lease under the new token. A verification claim supersedes into a verify
delegation with a read-only lease, and no run holds write authority under that epoch until a
recorded release and a later writer acquiring a higher token. Claim release never restores the
author lease, and further author work is a new run (#191). The fixer acquires the exclusive write
lease with a higher token after the writer settles or is fenced and writes as holder of the branch
and pull request class. The reviewer read-only lease coexists and grants no write authority. Section 13
defers both leases, and says what must wait for them. The
merger merges only after the author settles or is fenced (#191, #192, #140).

Hold fences writes for the held run and descendants at once, preserves resumable state, and records
its reason and return state. Release is recorded with who released it and restores authority only
where the lease never moved, because hold never resurrects a stale token. Waiting expects an
external event, paused is suspended at a checkpoint, and hold fences write authority (#191, #90).
Host runs have run records. A hook, attach, CLI or web claim is
presence-only and exempt in v1: it has no run record and no delegation, authorizes no external write
and records no spend, so it needs no draft, since it creates no run (section 13). Every other claim
path, including connector, Zo, and steering claims, drafts a delegation, and a run is created only after
the grant, or is labelled presence-only and exempt (#191, #197).

Prompt text is never read into evidence, which carries metadata, hashes, and omission identifiers
only, never prompt, message, or summary bodies. A human message never approves a permission, which
is approved only on its named approval surface and recorded there (#197). The host relays steering
controls, including stop, approve, and message, to the session on its machine (#70, #190). Start
delivery acknowledgement covers host receipt of Start messages and delivery events over the host
WebSocket, owned by #104 (#104, #190). Inherited evidence is trusted only while its pointers, grade,
coverage, and sync state remain valid, with inherited hashes listed in a ratification receipt. The
rest is re-derived or explicitly overridden with a reason, never silently continued (#191).

## 8. Retry reconciliation and failure taxonomy

Retries reconcile desired state against observed state with an idempotency key scoped to source,
action, and target. Before repeating an external write, the retry reads back the target where
allowed to establish whether it landed, partially landed, or did not land. An unprovable write
records uncertainty as a first-class run state and requires approval or compensation, never a blind
retry and never a guessed landed or failed record. Uncertainty clears only by approval, verified
compensation, or settling read-back (#193).

A settled run's failure record uses three aligned axes: terminal state from #90, termination and
failure reason, and blocker kind or explicit none where no blocker applied. This document states the
invariant, #193 owns the reason and blocker enumeration for the retry chain, and #195 owns the event
kind list and shared failure reason values. An unknown axis value is a retryable error at write
time, and no free-text reason stands in for a closed value. Each retry links its predecessor and that
run's reason now; the blocker axis is deferred to section 13 (#193, #195, #90).

## 9. Verdict and merge gate

`recordVerdict` writes the verdict object when a review ends, the card shows it, and the merge gate decides from it
(#199, #326).

Reviewer and fixer runs sit under the writer's parent delegation in one accountability envelope and
budget. Runs are scoped by the internal signed record and runtime-minted per-write-class
credentials, never by a capability a run presents. The reviewer is read-only with no GitHub
credential, and the fixer is write-bounded to the branch and scope under the exclusive lease (section 13 says when).
Writer, reviewer, and merger are distinct runs with distinct agent profiles, and no run merges work
it wrote or on a verdict it produced. One accountable person may stand behind all three in the
normal Start loop, recorded rather than treated as a separation failure. After v1 (trigger: a second reviewer profile), the
countersigner must be a person distinct from the author accountable person and from the owner asking for loosening, and #199
owns that record (#140,
#199, #192).

Which program does a host's run is an agent adapter's (`src/agent/`, #396), picked by harness name. It builds the
command, reads the run's output into its final message, error, counts, list price and model, says which of those it
can promise, and knows its own hooks and MCP client name. No code that runs a host's runs or reads hook payloads
checks for an agent by name. Factory files still accept only `claude-code` (`src/factory/worker-file.ts`, #401),
and cloud runs, which are Claude-only, are labelled `claude`.

An adapter also says whether its runs deliver their own work (`capabilities.delivers`, #399). Claude Code's do: they
commit, push and open the pull request. Codex's do not, since its sandbox refuses a commit, so the host does it
(`src/host/deliver*.ts`). Such a writer or fixer gets the issue in its prompt and no GitHub sign-in in its environment
(`src/host/no-credentials.ts`, `src/host/withheld.ts`), and its `WBOARD: DONE` is not believed: it asks with
`WBOARD: DELIVER`, and the host reports done with the pull request it delivered to. Codex filters its commands'
environment by name, so its adapter sets everything the host adds for the run again. `runsRoles` stays false
for Codex until a real run has passed.

The adapter also says who pays for a run (#397): `api_key` when the run's own output proves it, else `unknown`.

To add an adapter, implement `AgentAdapter` (`src/agent/contract.ts`), list it in `src/agent/registry.ts`, and add
it to `tests/agent-conformance.test.ts` with samples of its program's real output, as `tests/fixtures/agent-claude.ts`
does: command, finished runs with and without a price, failed, cut-off and forged runs, and its hooks. A program that
prints events also gives `noEnd`, output without its last event; it is optional. Claude Code's events (a whole list,
or JSON on every line, with a `system/init` event) are spoiled without a result. Then run
`bun test tests/agent-conformance`. An adapter claims usage or cost only once it passes.

A role runs where the writer ran unless the delegation names another runner (#256). Placement is a backend adapter,
not a second loop: the same sync, reviewer start, gate, and fixer start drive cloud runs through the Managed Agents
adapter and host runs through the host adapter, on the same cron. A host writer's done report gets a reviewer on the
same machine, ITERATE gets a fixer there, and the next round follows, recorded under the host the record names. The
server sends a host only structured fields: work item, role, model, budget, and pilot. The host builds every prompt with the
functions the cloud uses, runs the role headless, reads the last line itself, and reports only that reading and token
counts; transcripts never leave the machine. A host announces
`roles` in its hello when it delivers a factory role's instructions, and the server refuses a role on a host that does
not. The role is part of the Start's duplicate check, so another role is not a double click. A reviewer's findings stay on the host for the fixer that answers them,
and the server holds only the verdict's summary, the findings' counts, paths and line numbers, and a hash of the output,
never their text; the run's status sits in Durable Object storage until the run is forgotten. A host reviewer reads the issue and diff with the person's token and
runs without their GitHub credentials. It reads a clone made for that run, with its own git config and hooks and no
remote; a review that changed a tracked file, the commit, a branch, the staged files or git's settings there is
refused, for every harness (#396). A host verdict comes from the author's own machine, so it is advisory: a host
review holds no merge credential and never auto-merges, and a person merges. A host run bills the person's own subscription: it records token counts at zero
cents, since no API money is spent, so the budget never parks it and the round cap bounds the loop. A host that is gone
fails the role to a person, and a run whose host is disconnected and silent for 30 minutes ends failed (#256).
A run its host never reported on is sent again when that host registers, and once more after 3 minutes while it is
connected; with no status 3 minutes after that, it ends failed because the host never took it, and the host is told to
stop it. The host reports `starting` as soon as it takes a run, ignores a run ID it already took (kept in
`~/.config/wboard/seen-runs.json` across restarts), and pings every 30 seconds, reconnecting when a ping goes
unanswered (#259). A reviewer that ends failed because its host never took it is restarted once, after that host says hello
again (an open socket is no proof, as a sleeping computer's stays half-open), unless a later run of the work item exists.
Until it launches, a reviewer's status says `preparing`; one quiet for 10 minutes in that state, or that the host gave up
on because the server never answered, counts as never taken (#388). Before it launches, the host sends its status and then a ping that the runtime
cannot answer on its own, and waits for the pong, across reconnects, for up to 10 minutes: a stop for an ended run
arrives first. A run not ended that reports nothing for 30 minutes ends failed even while its host is connected, once
the host has also been seen awake, by its pings, for 10 minutes of that silence, so a computer that slept gets time to
report (#536). On Windows, where an agent the host starts directly dies with it (one started through `cmd /c` can outlive it, so
both reasons ask a person to check the folder), a restarted host reports at once the runs it lost
(`~/.config/wboard/open-runs.json`). A card whose
latest writer run failed says why in wboard's words; an error's or an agent's own text is never shown. The server stops any live status for a run it has ended, stopped or forgotten (#374). A stop for a host that is offline is refused, so the run is not recorded as stopped, and it is sent at the host's next hello or status until the host reports the run ended (#285). Hosts up to 0.1.2
send no `preparing` and do not wait; every server since #259 answers the ping.

Patch identity is the diff hash over the canonical diff: changed paths, change types, file modes,
added, removed, and unchanged context lines in order, hunk boundaries without their offsets, and a
content hash per changed binary file, excluding commit message, author, timestamps, index lines, hunk
offsets, head SHA, and base SHA. Context lines are hashed so a line moved within a file changes the
hash.
Git patch-id is an auxiliary diagnostic no validity rule compares. The verdict binds to patch
identity, to definition_hash holding the resolved definition hash, and to its checkpoint seal, and
records coverage, sync hash, derived staleness, negative control where one applies, evidence grade,
and three-valued status. Formal evidence kinds are after v1; trigger: the first non-review evidence
producer (#199, #200, #194).

The gate authorizes merge only when current patch identity equals the verdict patch identity,
definition_hash equals the pinned resolved hash, the verdict is non-stale under coverage and sync
hash, the seal is settled or waived as below, checks are green, and org policy allows merge. Head
and base SHAs are display evidence only. A head change alone never blocks merge when the diff hash is
unchanged and the carry receipt links old and new base. A base change blocks it, hash unchanged or not,
when the base changed a covered file since the review, or when wboard cannot read the whole list of what
changed there (a failed read, 300 files or more, or a rewound branch). A diff hash change, including
tests, docs, or lint config only, and a definition hash mismatch each block merge until a fresh
verdict exists (#140, #199). A review with no saved record goes to a person, except an ITERATE at exactly the reviewed
head, whose findings need no record to start a fixer (#326).

Sufficiency defaults fit the ordinary reviewer path: grade 2 evidence, meaning the claim is pointed
at the line, coverage of every changed path named in the covers list, and no negative control.
Green checks alone cannot produce a pass (#199). After v1 (trigger: a
delegation that needs a coverage requirement above the default), a delegation may opt into
requirements stricter than the defaults. Grade, coverage, and negative-control caps apply only under
that opt-in, capping a miss at inconclusive or unproven unless a recorded waiver with reason, expiry,
and approver covers it, and no standing waiver is needed at the defaults (#199). A provisional
verdict may exist, but merge stays
blocked until the seal settles for every touched repository scope, with partial state explicit per
repository, and a verdict with no seal yet authorizes no merge. Waiving settlement requires a signed
superseding record naming who and why, visible wherever the verdict is consumed. Same-family review
is recorded and marked weaker, unknown verifier family records as unknown, and carry across a rebase
requires unchanged patch identity with a receipt linking old and new base (#199, #200).
Countersigning and gate loosening by countersign are after v1; trigger: a second reviewer
profile (#199).

A settlement waiver lasts at most 7 days, binds to one patch identity and one seal, or to no seal
where the run has none, and is signed by a person profile. It stores a salted digest of `why`, so
redaction removes the text. It never covers a blocking finding, a failing check, or missing
migration proof. A waiver does not release the reviewer-start hold (`evidenceStart`) (#314).

A waiver is withdrawn by a signed revoking record that supersedes it (#315); otherwise it lapses at
expiry. The waiver is never edited. The record is append-only, at most one per waiver, signed under
its own key, and logged as `verdict_waiver_recorded` with `waiver_kind: settlement_withdrawn`, which
supersedes the waiver's event. Its signer may withdraw it, and so may anyone who now meets
`waivers.minimumRole` on every waived repository; `ownRuns` does not apply, because withdrawing only
closes the gate. The caller rules are those of signing. A second withdrawal returns the first, and the
same person may then sign a new waiver. Each waiver is withdrawn by itself, so another person's waiver
of the same patch still counts.

A withdrawn waiver stops counting at once. The registry also drops a review's claim to merge on it,
in the same write, so one the gate read before the withdrawal merges nothing and a later sweep
decides again. A merge whose claim was written first still goes ahead: a withdrawal does not cancel a
GitHub merge in flight or undo a merge.

A revoking record that does not verify, or names another org, run or waiver, never revives a waiver:
a waiver with any stored record does not count. It is not silent either: the run shows the waiver as
withdrawn and unverified, the Worker logs it, and withdrawing again is refused. Only wboard writes
these records, so this means the store was damaged; the person signs a new waiver. A withdrawal the
event log holds counts the same way when its record is gone. Losing both revives the waiver until it
expires.

A preview lists the run's withdrawn waivers, and signing repeats them. A withdrawal after the preview
refuses the signature in the same transaction as the write, so a request in flight or sent again
signs nothing; the person previews again.

The card is the one surface (#315). It shows what would be signed and echoes it back, drops the preview on any
refusal or change of the card's evidence, and never styles waived evidence as settled. A merge that relied on a waiver
says so on the card, and its reason ends with "evidence waived by waiver_...". The card shows the button to everyone:
the server decides who may act.

A person signs or withdraws a waiver only in a browser signed in to the board, with the page's CSRF token (#315),
never from a message, the MCP tools, the CLI, a run's token (`wbs_...`), or a run. Signing takes merge authority on
each waived repository, which the org sets in `wboard.yml` on the default branch of its `.github`
repository: `waivers.minimumRole` (`write` by default, `maintain`, `admin`, or `owner`) and
`waivers.ownRuns` (`true` by default), whether a person may waive a run they started. An invalid
value or a failed permission read refuses. The server reads the live pull request, computes the patch
identity itself, and re-reads the settings and the permission at signing.

Classifier, command, and webhook verdicts carry a registered producer agent profile with no person,
recording producer kind, null person profile, null run ID, and a pointer or hash of producer output.
Claiming a person or run for such a producer, or using an unregistered producer, is invalid for the
gate, and the producer agent profile must differ from the author's. Findings, per-check status,
coverage, and evidence are required, because a bare green status is not a verdict (#140, #199). A
pass_with_notes verdict merges only when no finding is above nit and every other gate condition
holds, with notes readable on the card and gate record. Above nit it never merges: a MERGE with such
notes goes to a person, and a fixer starts only when the reviewer asked for changes (#140, #326).

Cancelled checks are checks unavailable, neither green nor a failing finding, and empty checks also
read as checks_unavailable, which never reads as clean. The gate does not merge while checks are
unavailable and does not send the writer to iterate for cancellation alone. The gate decision
records the verdict, diff hash, unavailable checks state, failure reason checks_unavailable, and
waiting-for-checks outcome, superseded when checks settle (#140,
#195). The waiting decision is written once per verdict and head, and the next one names it in `supersedes_seq`. When
the reviewed commit's checks then pass, a new verdict record that states so supersedes the one saved during the wait.
An override made while the gate waits stays the last word: wboard neither merges nor starts a fixer. The limit is 30
minutes after the review ends, not yet an org setting. Each `gate_decided` event names the verdict record it decided from, or none, with the failure reason and the
record's same-family mark (#326). Gate decisions are logged superseding records, a human override is a superseding
decision with reason and decider that never edits the verdict (`gate_overridden`, #439; it authorizes nothing), and
auto-merge is off by default.
Factory, org policy, merge policy, and workflow changes are never auto-merge eligible, and deploy or
publish opt-in does not lift that exclusion (#140, #195).

The auto-merge and deploy proof requires five recorded preconditions. First, explicit organization
opt-in to auto-merge and deploy, which otherwise default to a person. Second, opting wazootech in
amends the family rule reserving those actions to a person in the same step. Third, the #170
prerequisites for turning autoMerge on are complete, including required-checks reading, settable
policy, and the fixer holding the exclusive write lease (deferred in section 13, so auto-merge stays off until it
lands). Fourth, the proof delegation carries the merge
bit, since merge requires that bit plus a passing verdict. Fifth, the verdict comes from a distinct
run and agent profile from the writer. Missing any precondition sends the pull request to a person
by design (#157, #170, #140).

wboard merges only under the delegation of the run whose work was reviewed (#438). A fixer's run carries the delegation
of the writer it fixes, so its push is judged by that one. The run registry checks it as it stores the merge claim: the
delegation verifies, is granted (not parked, expired, retracted or superseded), is for the same work item, has not been
narrowed, grants the merge bit, and records the definition hash the run records. Otherwise a person merges. A
retraction after the claim does not cancel a GitHub merge in flight. No Start grants the merge bit yet.

A MERGE also needs the writer's evidence seal settled. The gate binds the seal by patch identity: it
reads the seal the verdict names and requires that seal's patch identity to equal the verdict's. It
refuses with `evidence_unsettled` unless that seal is settled or a settlement waiver above covers it
(#199, #312, #314).

For each review stamped to have a record, the gate runs in this order, and any unknown goes to a person (#326):

1. Today's gate, over facts read fresh at the live head, so its rules (the always-human list, modes, CI) still apply and
   the record can only narrow them. The diff, the changed files with their blob shas, the modes and the checks are all
   read by commit SHA, never by pull request number, so a branch moved and moved back cannot mix two commits. The pull
   request is read again afterwards; a push in between is read again later.
1. The record of this review, which no other review's record supersedes. While its save is due, the gate waits up to 30
   minutes; a review is not claimed until what its record is built from is kept. With no record, an ITERATE at exactly the
   reviewed head still starts a fixer, and everything else goes to a person, with the reason when wboard knows it. A
   record whose content no longer matches its ID, or that names another org, work item or author run, goes to a person
   and is logged.
1. On a moved head with the same patch identity and coverage that is not stale, a superseding carry receipt is stored
   before anything acts. It names the seal ending at the new head, or else the old one, which holds only while its patch
   identity equals the live one. Keeping the old seal is deliberate, although #326 asked for a seal of the new head or
   none: the seal binds by patch identity, not by head. The record keeps the reviewed commit's CI, so that CI must also
   pass: the gate waits while it runs, was cancelled or cannot be read for a moment, and names the commit if it blocks.
1. The record's own conditions above, then the org's policy. A provisional verdict is settled only by a waiver of the
   run's latest seal, or of no seal.
1. The merge is pinned to the head the gate checked. The base branch can still move in between; only its required
   checks guard that.

A fixer starts only from findings about the live head or the same patch; evidence and coverage gate only a merge. A
review from before the stamp is judged from its verdict, at the head it read.

## 10. Event log, projections, and message privacy

The per-org append-only log is the source of truth for execution provenance, including delegation,
run transitions, attempts, holds, narrowing, checkpoints, verdicts, gate decisions, external writes,
spend, and visibility changes. The provider remains truth for work item and change facts. Sequence
is monotonic per org, and projections state cursor and input snapshot (#195).

Presence, board, and spend name their non-log inputs and never claim derivation from events alone.
Presence adds the lease clock and heartbeats for liveness, last heartbeat, lease expiry, and
evaluation time. The board adds source-control facts, including work item and change state, head and
base revisions, checks, review threads, and mergeability. Spend adds provider usage, with unreported
usage projected as unknown and never zero. Recorded delegation state and run transitions rebuild
from the log alone, while liveness and lease-expiry endings also need the lease clock (#195).

Each event carries a previous-hash over the prior event hash plus this event's metadata and content
hashes. Verification recomputes a cursor range and reports the first sequence where the chain
breaks, detecting silent deletion, insertion, and reordering from an export. The hashed field list is in
[`event-log.md`](event-log.md). The hash function and
field list follow #194 canonicalization, and heartbeats never enter the chain (#195, #194). The log
carries metadata and content hashes, not full bodies, and dense session data stays with the session
under its hash. Body hashes are salted per message with the salt beside the private body and never
in the log, so the log alone cannot confirm a guessed body. Retention is indefinite by default. A
future Vercel adapter mirrors metadata only (#195, #198).

Redaction is only a superseding tombstone naming the redacted sequence, actor, time, field names,
and a metadata-safe reason category. The body outside the log is deleted or made inaccessible and
its salt destroyed. Named sensitive metadata, including why text, labels, free-text decision detail,
and disclosing evidence pointers, reads on every path, including export and operator tooling, only
as placeholders. Sequence, previous-hash, event hash, and non-sensitive metadata remain, so
verification still detects tampering across the tombstone. Erasing redacted values is the sole
exception to no event rewrite, and it never changes sequence, hashes, or non-sensitive fields
(#195).

Export requires an org member holding a named export authorization for that org, granted and revoked
as a recorded authorization, never inferred from membership, board access, or operator access.
Non-members and unauthorized members cannot export. Each export records member, org, cursor range,
and time (#195). Decision rows record decision, reason, evidence, and result, corrected by
supersession. Why text and labels are metadata-visible to anyone who may read metadata or an
authorized export, so writers must not place body content, participants-only content, secrets, or
private material there. Unsafe detail belongs behind an evidence pointer or content hash, and the
schema body-field rejection does not excuse copying bodies into why text or labels (#195).

Events use three separate axes with no borrowed values: kind for what happened, terminal_code for
how the subject ended or null, and failure_reason for why a subject is blocked, waiting, parked,
sent back, or ended adversely, including on non-terminal events. This document states the invariant,
and #195 owns the enumerated kind, terminal code, and failure reason lists. Legacy type is a read
alias for kind that writers never write, decision rows write activity and never phase, and blocked
records as an activity change (#195, #90). Unknown kind, terminal_code, failure_reason, or activity
values are preserved exactly, marked unknown, skipped in derivation with the skipped count reported,
and round-tripped unchanged by export. Unknown values are never retryable read errors, never a pass,
never completed, and never clean (#195).

Projection soundness is enforced server-side where projections are computed and served, not as a
client convention. Views cannot hide failed, stale, unchecked, or doubt-bearing work from the
accountable profile, and summaries report hidden counts by state. Redaction must not launder status,
because redacted items still count and show state, and not checked never renders or aggregates as
holds (#195, #199).

Message bodies are private to participants by default, with board-visible sender, recipient, work
item, kind, time, and delivery metadata and no blanket admin body access. Visibility is a per-thread
field present and logged in v1. Explicit share is prospective only, widening readers for bodies sent
after the share and never exposing participants-only bodies. There is no GitHub body mirror in v1
and no share copies a body to GitHub. A later mirror requires consent of all participants for
participants-only bodies and must refuse on any withheld consent. Widening mechanics are deferred
(section 13), and old bodies stay fail-closed (#107, #198).

## 11. Factory definition and Open Factory Spec import

The repo factory.yaml, versioned with the code, governs the work item, and org-level or cross-org
descriptions do not govern other repositories. Org policy is the separately hashed envelope, not a
substitute definition. With no repo factory.yaml, the effective definition is the documented org
config and model policy definition fields, the stamp records that no repo definition was present,
and org policy enters only the envelope hash. Repository declarations are scope checks only (#33,
#194).

A factory spanning a subset of repositories lives in a home repository. Membership is a list of
provider-qualified repository references, and members may be on different providers. The factory
definition names its governing home binding. When the home repository is on two providers, that
binding's copy supplies the definition hash (#245). The shared base definition,
factory.yaml plus its worker files, is checked into the home repository, and each member repository
keeps its own governing factory.yaml that extends the shared base. The home definition lists the
member repositories it covers, and listing alone does not govern a member's work items, because
repository declarations are scope checks only. The member repository's resolved definition governs
its runs, bounded by org policy as the envelope. Resolution runs from shared base defaults to member
overrides, and then the envelope constrains the grant. A member override may narrow or specialize,
and it may not widen past the envelope. The resolved-definition hash covers the shared base at its
resolved identity plus member overrides, so a receipt proves which base version and which overrides
produced the work, and changing the base creates a new resolved hash while in-flight delegations
finish under the version pinned at grant. Extends resolution is after v1,
with the first real second repository wanting the same factory as its trigger, and #33 carries the
acceptance fixtures the implementation checks against, including distinct resolved hashes per
member, envelope-widening and unreachable-target failures closing, base changes leaving pinned
delegations untouched, and absence recorded rather than inherited by proximity (#33, #194).

Delegations and runs stamp three distinct values: source-file hashes naming approved files, the
canonical resolved-definition hash naming what took effect, and the org-policy envelope hash naming
the bounding envelope. Every hashed field partitions into exactly one hash, so org policy changes
move only the envelope hash in factory and fallback cases alike. A singular definition_hash always
holds the resolved hash, and source and envelope hashes keep distinct names (#194, #33). The
resolved hash excludes person and one-run choices, including accountable person, payer, model and
harness choices, resolved slug, budget, expiry, granted bits, maximum write-run count, and granted
secret names, which snapshot on the delegation with their layer. Definition-level model policy is a
definition input and a person's pick inside it is not. Secrets never enter hash inputs in
recoverable form. Equal definitions therefore resolve to equal hashes across persons, payers,
models, and budgets (#194, #192).

Stamps pin at grant. Later source, default, or envelope changes alter no existing stamps, in-flight
work finishes under its granted stamps, and adopting a change requires a superseding delegation
stamping new values beside old ones. A changed definition hash requires supersession even when
stricter, because it is evidence identity, not a narrowing term (#194, #192). v1 records definition
identity only. Definition validity is after v1; trigger: a second model or harness version in use.
The validity stamp records the validated model and harness scopes and the revalidation triggers, and
shows the derived needs-revalidation state at grant, on the board, and on verdicts produced under
lapsed validity. The stamp comes first: grants proceed with the lapsed state visible, never
substitute the latest definition version, and no surface calls the stamp a grant gate. Grant-time
enforcement follows the stamp (section 13) (#194, #346).

The merge gate treats `workers/*/worker.md` as always-human beside `factory.yaml`: a pull request touching a
worker's instructions needs a person even with auto-merge on, while other files under `workers/` do not. The
rule lives in `src/backend/review-policy/factory-paths.ts`, read only by the gate and outside the hashed policy
(#379, #33).

Start reads the factory behind `WBOARD_FACTORY` (`on`; default `off`, so a flag-off Start makes no new GitHub call and
every hash is as before). `stamp(task)` reads only the work item's own repository, as the starting person, through
`readFactory` with a 10-second limit per request. With no factory the stamp is unchanged, after at most two calls. With
one, its resolved input joins the definition hash, its name, spec version and ignored sections ride on the stamp, and
one `factory:<hash>` source entry names the file set it read, not one file. Beside the hashed input, the
stamp, terms and run also keep the bare foreman's name and each `spawnableBy` list as written
(over 4,096 characters of JSON, only a count of the entries); a read that found no
factory sets `noFactory`, and with neither key nothing was read. `wboard_delegation` shows these. An invalid factory or a
role model outside `models.allow` throws `FactoryRefused`, and a failed read throws `GitHubError`: the preview returns
`{fix}`, and a Start creates no delegation and no run. A run copies the factory stamp at reserve (#380, #33). `FactoryRefused` carries the
repository, the commit, each refused section (at most 20, then one line counting the rest) and each ignored section
name (also when the factory fails to parse). Only `section` is free of file values; `reason` may quote the found schema
version, so the log never stores it. A factory read is reused for 60 seconds, keyed by a hash of the person's token and
the repository, so it is never shared between people; only settled reads are kept, and a failure is not. An
org-wide default factory in `wazootech/workspace` is after v1; trigger: a second repository adopting a factory (#33).

Each refused Start, new or continuing, cloud or host, leaves one `decision_recorded` event (#383): the Start path
catches `FactoryRefused` and posts it to `/internal/events/factory-refusals`, which appends the event with decision
`factory_refused`, the repository, the commit, and the refused and ignored names with their counts (names joined to 200
characters). It holds no file value and no reason. A preview, an accepted Start, and a run under a delegation write
none. If the write fails the person still sees the refusal.

Import is a thin Open Factory Spec layer pinned to v0.2.0, parsing factory.yaml and roles into Start
presets with the definition stamp, without executing blueprints, automations, runners, scorers, or
benchmarks (#33). Meaning-changing sections fail closed, including blueprint execution, automations
and triggers, routing foremen, execution-changing environment definitions, spawn authority beyond
declared roles, and non- Claude workers while Claude-only stands. Refusals name each section and
field, and no subset executes silently. Only cosmetic unknowns warn and are ignored, recorded on the
receipt, and supported inheritance is implemented faithfully or rejected, never approximated (#33).

A bare foreman carrying only identity, role, and defaults with no blueprint, automation, or routing
reference maps to a coordinator preset with no routing behavior, recorded on the receipt. A routing
foreman fails closed with each reference named (#33). SpawnableBy naming only roles declared in the
same factory is recorded metadata with no behavior, recorded verbatim with a receipt stating it is
not enforced as spawn authority and changing no term or Start. SpawnableBy naming an undeclared
role, external actor, automation, blueprint, or other non-declared spawner fails closed, and spawn
authority comes only from a delegation (#33, #192). Claude-only binds Start execution and worker
declarations, so non-Claude workers fail closed rather than clamp or ignore. Local presence labels
for other harnesses, such as Codex, may show on a local hold and grant no execution, verdict, merge,
or spawn authority (#33).

Target membership shapes, for illustration. v1 builds none of them (#33):

- One repository.
- A subset of repositories on two providers.
- A whole organization, plus one repository on another provider.

A repository can live on two providers. This is uncommon outside mirroring and gradual migration.
Identity, bindings and one governing binding per area allow for it, and v1 builds no workflow for
it (#245).

### What the hashes cover

Three hashes, each `sha256Hex(canonicalize(input))` over a typed builder's copied fields (`src/core/definition/`). A
field is in exactly one hash.

| Hash                | Terms field      | Covers                                                                                                                                                                                           |
| ------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Resolved definition | `definitionHash` | `schema`, `models.default`, `review.mechanism`, `maxRounds`, `autoMerge`, `deploys`, `publishes`, `pairing` (sorted by key), `alwaysHuman` (sorted, de-duplicated), `factory` (when one governs) |
| Sources             | `sourceHashes`   | `"<path>:<sha256 of raw bytes>"` for each approved file, and `"factory:<sha256 of the factory's file set>"` when a factory governs                                                               |
| Envelope            | `envelopeHash`   | `schema`, configured `models.allow` (sorted), `ceilingBits`, `maxBudgetCents` (shipped), `maxExpiryMs`, `maxWriteRuns`, `payer.offers` (sorted), `payer.default`                                 |

Left out of every hash: person, payer chosen, model picked, harness, budget ceiling, expiry, bits granted, maximum
write runs, secret names, timestamps, board sources, hosts and search queries, the paying key's model list,
`credentialRef`, vault entries, prompts.

The singular `definition_hash` (a run's and an event's) is the resolved hash. A run copies its delegation's
`definitionHash` and `envelopeHash` onto `RunRecord.definition` at reserve; reviewers and fixers copy their
delegation's pin, and source hashes stay on the delegation. Old rows have none and read as not stamped.

v1 check: at a writer Start that continues an open delegation, a pin that differs from the current resolved hash
(in either direction) refuses with `the definition changed since grant; start with new terms`, granting and reserving
nothing. A null pin, or a request with no stamp (logged with a warning), skips the check. Nothing resolves a latest
or pinned definition in its place; "start with new terms" supersedes, and the chain holds both. Reviewers and fixers
the cron starts are not re-checked in v1: that path has no board config and the review policy is a shipped constant.

### The factory in the hash and the stamp (#33)

`DefinitionInput` gains an optional `factory` object, only when a factory exists: `{schema: 1, specVersion, name,
repositories (sorted), roles (sorted by name: name, kind, effective model, promptHash, spawnableBy sorted or null)}`
(`factoryOf`). `SCHEMA` stays 1, so a repository with no factory hashes byte for byte as before and open delegations
stay valid. Only `definitionHash` moves; the envelope hash does not.

The source list gains one entry, `factory:<sha256 of the canonical sorted [[path, sha256 of raw bytes], ...]>` (72
characters, so with `wboard.yml` the joined list stays under 200). It names a file set (`factory.yaml` and each
`workers/<name>/worker.md` read), not one file (`factorySourceOf`).

The stamp, the delegation's terms and the run's `definition` pin gain an optional `factory: {name, specVersion,
ignored}`, omitted when there is none, so the `termsHash` of old and no-factory terms is unchanged. `checkStamp` bounds
it (name 80, spec version 20, at most 20 ignored names of 80). No `factory` key means no repository definition
governed; the view derives "org config only" and nothing is stored for it. A run copies `factory` at reserve.

### Parsing factory.yaml (`src/factory/`, #33)

The parser reads a repository's `factory.yaml` and `workers/<name>/worker.md`. It is pure: it reads nothing
from GitHub, stamps nothing, and executes nothing. The factory files are read at the default branch's head and
hashed as input. Input is untrusted:

- Limits: `factory.yaml` 32 KiB, each `worker.md` 64 KiB, 32 workers, 512 KiB in all, YAML nested at most 8 deep, no
  aliases, no duplicate keys, worker names `^[a-z0-9][a-z0-9_-]{0,63}$`, factory name at most 80 printable
  characters. CRLF becomes LF before any hash.
- Version: exactly `0.2.0`, or `0.2.0+wboard.1`, which is that version with wboard's way of naming repositories. It is
  compared as an exact string, never by SemVer order, which ignores what follows the `+`. Anything else, `0.1` and any
  other suffix included, is refused naming the version found and the ones supported. An unknown key without the `x-` prefix is refused; `x-*` keys are ignored and only their names kept.
- Every key the spec's schemas define sits in a table (`classify.ts`) as accepted, warned, refused, or refused unless
  empty. Refused: `blueprint`, `hooks`, `secrets`, `mcpServers`, `networkPolicy`, `runner`, `requiredRepos`,
  `extends`, `params`, `cloudProviders`, `integrations`, `scorerDefaults`, `reasoningLevel`, `auth`, a harness other
  than `claude-code`, `codeForges` other than `["github"]`, an empty model, `model` with `harness`, `spawnableBy`
  naming an undeclared worker, zero or two foremen, a worker that fails to parse, and the root directories
  `automations/`, `skills/`, `scorers/`, `benchmarks/` and `webhooks/`. Warned and ignored: `description`, `x-*`, and a
  `runners/` directory. A refusal names keys (capped, `[A-Za-z0-9_.-]` only) and never a file value.
- The parser is hand written and default-deny, because Workers forbid ajv's code generation. Tests check it against
  the schemas vendored in `tests/fixtures/ofs-0.2.0/` (pinned to commit `b1eb020`, with descriptions removed and the
  blueprint graph abridged, since every blueprint is refused) with `ajv`, a dev dependency.
- The result lists each role with its effective model (worker, else `workerDefaults`), role kind, `spawnableBy`
  (recorded, not enforced) and a SHA-256 of its LF-normalised body. The foreman is the coordinator and is not
  startable. The repository the work item belongs to must be listed; other listed repositories are recorded and
  govern nothing.
- In `0.2.0`, an entry is `owner` and `name`, with `codeForge` when it is not GitHub, and the work item's repository is
  matched by name.
- In `0.2.0+wboard.1` (#250), every entry also needs `id`, the provider's own repository ID as quoted text, with
  `codeForge` and `instance` for anything but github.com. `owner` and `name` are labels only. Membership needs the ID the
  provider gave when the factory was read, so a name that now leads to another repository is refused. An entry may
  list `mirrors`, other copies that never govern; work on one is refused, naming the repository that does. A copy
  listed twice anywhere is refused. The definition hash covers the IDs, not the labels.
- `codeForges` still takes `["github"]` only, since v1 ships only the GitHub adapter; listing a repository of another
  provider states membership and runs nothing there.
- A Start holds the factory it read to its own read of the repository, made after it: the same ID before the files and
  after them. A cached read or a name that moved is read once more, and a second mismatch refuses the Start with "try
  again". Without either ID, `0.2.0+wboard.1` refuses and `0.2.0` goes on.

  ```yaml
  repositories:
    - { owner: acme, name: app, id: "123456" }
    - owner: acme
      name: lib
      codeForge: forge
      instance: forge.test
      id: R-one
      mirrors: [{ id: "789" }]
  ```

### Reading factory.yaml from GitHub (`src/github/factory-read.ts`, #33)

`readFactory(repo, token, fetch)` reads as the starting person, with the OAuth token and never the run's. It probes
`contents/factory.yaml` on the default branch. A `404` there is "no factory" only if `repos/{o}/{r}` then reads with the
same token; a `404` on both refuses, since GitHub also answers `404` for a private repository the token cannot see.
When the file exists it resolves the default branch head once (`commits/{branch}`), lists the tree recursively, and
reads `factory.yaml` and each `workers/<name>/worker.md` at that SHA, so all files carry one commit. Any other failure,
a truncated tree, or a symlink or submodule on a read path throws naming the status; a failure never reads as absent.
It returns the files, the SHA and `[path, sha256 of raw bytes]` pairs for the later hash. It parses and stamps nothing.

### Delivering a role's instructions on the host (`src/host/role-instructions.ts`, #33)

A run message may carry `instructions: {role, commit, hash}`: the worker's name, the factory commit and the SHA-256 of
its LF-normalised body, never the text. `parseRun` refuses a malformed one. The host fetches the commit if its clone
lacks it, reads `workers/<role>/worker.md` with `git show <commit>:<path>`, hashes the body and compares. A missing
file, an unknown commit or a different hash throws a `PlanError`, so the run fails before it launches and the text is
never dropped. The writer's and the fixer's prompts put the text ahead of wboard's own prompt, which keeps the last
word. A reviewer's prompt never has it: a role must not steer its own review. A message without `instructions` gives
the prompt it always did.

### Starting as a role (`src/hosted/factory-role.ts`, #33)

`StartRequest` and `TermsRequest` take an optional `role`, a worker directory name; the page offers a select, listed
from `GET /api/roles?task=`, when the work item's repository has a factory. The role is read at the default branch as the
starting person, before anything is granted or reserved. The role's model wins: the run's model is the role's
effective model, never the page's. It is refused when it names the foreman, an undeclared worker, a repository
with no factory, a refused factory, or a model outside `models.allow`. A cloud Start with a role is refused, saying
roles run on a host, as is a role on a host that cannot run headless. Roles on a cloud Start are after v1; trigger: a
person wants to run one in the cloud (#33). The run records `factoryRole`
`{name, sha, promptHash}`, and the host run message carries `instructions` (see above). `FactoryRefused` carries the
refused and ignored totals as numbers, which the refusal event stores as `refused_count` and `ignored_count`.

## 12. Secrets

Roles declare secret names and delegations grant a subset for the work item. Runs receive scoped
credentials for granted names only, injected at start, never every credential the pilot bound.
Undeclared or ungranted names fail closed at grant or injection with the name recorded. Receipts,
run records, and log entries record names and binding identity, never values. Payer credentials are
a separate grant from tool secrets, approved and receipted separately, and neither implies the
other. Narrowing or retraction revokes future secret access and fences a run holding an injected
credential from external writes when its grant is revoked. Placement changes injection location only
(#192, #33).

## 13. Deferred, with triggers

Deferred does not mean undesigned. Each item reserves its shape now in IDs, event types, and
nullable fields, and enters when its trigger fires.

- Definition validity (#194, #346): the stamp of model and harness scopes, revalidation, and grant-time
  enforcement. After v1; trigger: a second model or harness version in use. v1 records definition
  identity only. The stamp lands first (section 11); grant refusal, recorded stale-validity
  acceptance, expiry caps, and revalidation records follow it.
- Role prompts in the definition hash (#346). Trigger: a prompt an org can edit.
- Checking reviewers and fixers against the definition pin (#346). Trigger: the first saved org
  review policy.
- Context-transfer receipt (#201). Trigger: the first real harness switch, fork, or coordinator
  context pass in production. Version 1 reserves the event type and target run field, records no
  receipt bodies, and multi-repository sealing later binds verdicts per scope.
- Per-thread org visibility widening (#198). Trigger: the first user needing a thread readable
  org-wide, or the Vercel mirror spike, under the prospective share and consent rule in section 10.
- Labels, derived channel surfacing, and typed message kinds (#198). Trigger: the Vercel Board
  mirror adapter.
- Blocker axis on the retry link. Trigger: a gate that returns codes.
- Link from a new delegation to an expired or retracted one. Trigger: a person asking to follow a work
  item across delegations.
- Waiting-on-human decision objects, derived from events in v1. Trigger: the first decision needing
  expiry, escalation, or an asynchronous resolution packet. Research:
  `docs/research/decision-inbox.md`.
- Coordinator child delegations (#192). Trigger: a coordinator run genuinely needing to subdivide
  budget or scope. Reserved disjointness and serialization shapes do not authorize them in v1.
- Triggers and automations (#33), with Start manual in v1. Trigger: the first standing unattended
  automation, arriving with trigger receipts and template caps.
- Roles on a cloud Start (#33). After v1; trigger: a person wants to run one in the cloud.
- An org-wide default factory in `wazootech/workspace` (#33). After v1; trigger: a second repository
  adopting a factory. v1 reads the factory from the work item's own repository.
- Extends resolution for home factories (#33). After v1; trigger: the first real second repository
  wanting the same factory. The target shape and its acceptance fixtures are recorded in #33
  now, so the v1 thin import does not paint the pattern into a corner.
- A second harness as executor, with capability declarations and weak-harness ceilings. Trigger:
  admitting Codex as an executor rather than a presence label.
- Zo presence and dispatch (#36), shelved for the Claude-only MVP. Trigger: completion of the
  Claude-only MVP proof, then redesign against delegation, run, and log records, with Zo claims
  under the section 7 claim rule.
- Run records for presence claims (hook, attach, CLI, web human claim), with the attach-time
  provenance gap. Trigger: the first work that needs a run on a local claim, such as the checkpoint
  seal or write fencing.
- Lease fencing for the fixer and reviewer runs (#286, #338), which take no lease until then. A person merges
  every pull request meanwhile. Trigger: per-write-class credentials (#286), which the fencing needs. So autoMerge
  waits for both, as the third precondition in section 9.
- Imported or adopted session history. Trigger: onboarding a user with sessions they refuse to
  abandon, with prospective accountability only.
- Formal checking as a grant gate. Trigger: the first definition too complex to eyeball for orphan
  runs and gate reachability, starting with wboard's lease, claim, and retry protocol.
- Vercel Board mirror adapter (#198), mirroring metadata only. Trigger: a dogfood-stable log and
  Vercel Board out of rapid churn.
- Policy rule records, measurement evidence, shared-resource leases, and file-access evidence.
  Trigger: the first real user pain in each area.
- Opt-in review requirements stricter than the defaults, and waivers for those requirements. After v1;
  trigger: a delegation that needs a coverage requirement above the default (#199).
- Countersigning and gate loosening by countersign. After v1; trigger: a second reviewer profile (#199).
- Formal evidence kinds. After v1; trigger: the first non-review evidence producer (#199).
- Host pinning as a delegation term (#190), with host origin recorded as evidence in v1. Trigger:
  the first run that must execute on a named host.
- Parked runs waiting on predicates. Trigger: the first run waiting on an external condition rather
  than a human.
- Linked identities beyond GitHub (#192, #197). Trigger: the first surface needing a Slack or Vercel
  principal. Profile IDs and key migration are v1 work, not deferred.
- A second source-control provider (#245). Trigger: a named team or repository that needs wboard on
  another platform. Its capability gaps are mapped before any code.
- Deno as a separately supported and CI-tested runtime (#84). Trigger: the portable Node and
  web-standard replacements landing in a shape where Deno support is already free, so the CI
  matrix entry is the whole cost.
- Rollback refusal for seals (#200). Trigger: the first operation that reverts a tree to a seal.

## 14. Decision index

| Decision                                                                                          | Owner issue                  |
| ------------------------------------------------------------------------------------------------- | ---------------------------- |
| Profile identity, internal IDs, GitHub first linked identity, inbox and lease keying              | #192, #185                   |
| One work item and repo scope, inert drafts, Start grant, batch aggregate                          | #192, #42                    |
| Permission bits, presets, custom bits, subset ceiling, harness fallback, defaults, derived labels | #192                         |
| Envelope cascade, refusal naming the envelope term, layer provenance, leaving org-paid approval   | #192, #194                   |
| Narrowing never supersedes, widening always supersedes, retraction and expiry                     | #192                         |
| Signed record grant, minting order and binding, attenuation, transport resume                     | #192                         |
| Reserve and settle, park, fallback chain, buckets, price-table, unknown totals, child rollup      | #192                         |
| Cap precedence and defaults, $5 run, $20 person month, wazootech org $90                          | #192, #81                    |
| Write classes, one holder per class, irreversible approval, credential-less workers               | #192                         |
| Lifecycle, settlement, four run axes, blocked activity with required reason                       | #90, #191, #79               |
| Attempt boundary and sessions, in-policy swap binds next attempt                                  | #191, #193                   |
| Fencing token, claim, fixer lease, merger after settle or fence, hold and attach                  | #191                         |
| Claim paths, prompt evidence boundary, human message, host steering, Start delivery ack           | #197, #70, #104, #190        |
| Write-run maximum, round cap default two, retry reconciliation, failure taxonomy                  | #193, #140, #195             |
| Log truth, projection inputs, hash chain, heartbeats, tombstone, export, why and labels           | #195                         |
| Event taxonomy, unknown enums, server-side projections, hidden counts                             | #195, #199                   |
| Bodies private, prospective share and consent, no GitHub body mirror in v1                        | #107, #198                   |
| Governing factory.yaml, hash partition, envelope and resolved stamps, absence receipt, validity   | #33, #194                    |
| Home factory in a home repo, member extends base, listing does not govern, fixtures in #33        | #33, #194                    |
| Fail-closed import, bare versus routing foreman, spawnableBy metadata rule                        | #33                          |
| Claude-only execution and workers, other-harness presence labels                                  | #33                          |
| Reviewer and fixer placement, scoped runs, separation, countersign                                | #140, #192, #199             |
| Diff hash patch identity, display-only head and base, carry receipt                               | #199, #140                   |
| Sufficiency defaults, opt-in caps, provisional verdict and seal settlement                        | #199, #200                   |
| Classifier and webhook producers, pass_with_notes, cancelled checks                               | #140, #199, #195             |
| Never auto-merge factory, policy, merge policy, or workflow changes                               | #140                         |
| Auto-merge and deploy proof, five preconditions                                                   | #157, #170                   |
| Secrets subset, fail-closed, revocation, payer credential separate                                | #192, #33                    |
| Structured model identity, vendor exclusion, fallback ladder, inherited evidence                  | #192, #191                   |
| Column and activity naming, host naming, run naming, wb shorthand                                 | #189, #190, #191, #196       |
| Delegation object and no orphan runs, definition pinning, log and messaging shape                 | #192, #197, #194, #195, #198 |
| Checkpoint seal, context-transfer receipt deferred, thin OFS import v0.2.0                        | #200, #201, #33              |
| Automated review and auto-merge in the MVP proof, Zo shelved with trigger                         | #140, #36                    |
| Roles run where the writer ran, placement as an adapter, host runs at zero cents to the person    | #256                         |
| Node support in v1, portable core on Node APIs and web standards, Bun supported, Deno where free  | #84                          |
| Cloudflare free plan as assumption, terminology sweep                                             | #196, #177, #189, #190       |
| Source-control provider boundary, provider contract, and provider move                            | #245, #247, #248, #249       |

## 15. Maintenance rule

This document stays short enough to read instead of the issue set. A rule that cannot be stated here
in one or two sentences is not settled yet and belongs in an issue as an open question with a named
trigger. Enumerated lists may live in the owning issue, as event kinds live in #195, lifecycle
states and transitions live in #90, and failure taxonomy enumeration lives in #193 and #195,
provided this document states the invariant and names the owner. When an issue and this document
disagree, the disagreement is a bug in one of them and is fixed in the open rather than worked
around in code.
