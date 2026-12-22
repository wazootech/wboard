import { expect, test } from "bun:test";
import type { RepoId } from "@/core/scm/types.ts";
import type { PresenceRecord } from "@/presence/types.ts";
import type { Registry } from "@/worker/mailbox.ts";
import { repoOfTask, withRepos } from "@/worker/message-reach.ts";

const ONE = "repo_00000000-0000-4000-8000-000000000001" as RepoId;
const TWO = "repo_00000000-0000-4000-8000-000000000002" as RepoId;
const APP = "acme/app#7";
const REPOS: Record<string, RepoId> = { ws_one: ONE, ws_two: TWO };

const registry = (held: Partial<PresenceRecord>[], live: string[]): Registry =>
  ({
    held,
    live: live.map((id) => ({ id, task: APP })),
    repoOf: (id: string) => REPOS[id],
    delegation: () => undefined,
  }) as unknown as Registry;

test("one holder that proves no repository leaves a name without one", () => {
  const lease = { task: APP, repo: ONE };
  expect(repoOfTask(registry([lease], ["ws_one"]), APP)).toBe(ONE);
  expect(repoOfTask(registry([lease, { task: APP }], []), APP)).toBeUndefined();
  expect(repoOfTask(registry([lease], ["ws_bare"]), APP)).toBeUndefined();
  expect(repoOfTask(registry([lease], ["ws_two"]), APP)).toBeUndefined();
  expect(repoOfTask(registry([], []), APP)).toBeUndefined();
});

test("a run with no row borrows no repository from the others on its item", () => {
  const to = [
    { kind: "session" as const, id: "ws_bare" },
    { kind: "task" as const, id: APP },
  ];
  expect(withRepos(to, registry([{ task: APP, repo: ONE }], ["ws_bare"]))[1]).toEqual({ kind: "task", id: APP });
  expect(withRepos(to.slice(1), registry([{ task: APP, repo: ONE }], []))[0]).toMatchObject({ repo: ONE });
});
