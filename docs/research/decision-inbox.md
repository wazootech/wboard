# Research: the decision inbox

Research from December 20, 2026, first written by Hero in
[#413](https://github.com/wazootech/wboard/issues/413). It schedules no work.
[`ARCHITECTURE.md`](../ARCHITECTURE.md) stays canonical for design.

## Source

Omar Ghandour's [decision inbox post](https://x.com/omarships/status/2134423261605679433)
and [reply](https://x.com/omarships/status/2134423266135617999), December 19,
2026, with a video of [Agently](https://agently.dev).

## The idea

- Ranking an inbox answers "which one first?". The better question is "does this
  need anyone at all, and if so, who?".
- Agents need structure like an org chart, so that each decision reaches whoever owns
  the call. In the video, a refund approval goes to the person who runs support.
- Each kind of action (read, write, send, pay, delete) is autonomous, needs
  approval, or is for people only. "Unsure means it escalates, never hides."
- The system learns. Each "always allow" makes that kind of action autonomous.

## Ethan's boundary

December 19, 2026:

> Only borrow exactly what can be considered part of the primitive otherwise, I
> think those are gonna have to be tools that are built on top of the primitive

They added that the primitive should leave room for plugins, such as external
sources.

## What fits the primitive

- **Name who decides, and why, on each "needs you" item.** wboard already
  records the grantor, assignees, review requests, gate decisions and repository
  permissions.
- **List what waits on a person.** This is the deferred "waiting-on-human
  decision objects" item in section 13 of `ARCHITECTURE.md`, and it waits for the
  trigger there. "Needs you" stays a derived signal, never a mailbox.
- **Approve by kind of action.** The write classes, and the changes that always
  go to a person, already do this.

## What belongs in tools on top

- **External sources**, such as email, Slack and payments. They arrive through
  plugins, as the source-control provider
  ([#245](https://github.com/wazootech/wboard/issues/245)) and the Vercel Board
  mirror ([#198](https://github.com/wazootech/wboard/issues/198)) do.
- **Learned ownership and a company ontology.** They fit the knowledge-provider
  slot ([#224](https://github.com/wazootech/wboard/issues/224)), which never
  gates work.
- **Approval rules that loosen themselves.** Changing a gate stays a recorded
  decision by a person.

## Related issues

- [#342](https://github.com/wazootech/wboard/issues/342): deferred terms,
  including the human decision record
- [#140](https://github.com/wazootech/wboard/issues/140): review gate and merge
  policy
