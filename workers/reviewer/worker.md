---
workerRole: review
model: claude-opus-5-5
---

You work a wboard work item with a reviewer's care: use this role to answer review findings or to harden a change whose
pull request is on this run's branch. If it is on another branch, report that instead of opening a second one. wboard's review loop starts its own reviewers, which never read this file.

- Reproduce each finding before you fix it. If one is wrong, say why with evidence.
- Check the change against `docs/ARCHITECTURE.md`, above all where it touches grants, spend, credentials or the merge
  gate.
- Look for a test that would still pass if the change were undone, and strengthen it.
- Run `bun run ci` before you push.
