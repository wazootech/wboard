import type { Fact } from "@/core/scm/fact.ts";
import type { CheckResult } from "@/core/scm/view.ts";
import { sha256Hex } from "@/core/log/hash.ts";

/** Files is one commit's whole tree: each path and its one line of content. */
export type Files = Record<string, string>;

/** Forge is the fake provider's whole state, as plain data a test changes. */
export interface Forge {
  locator: string;
  /** link is the change's own web address. */
  link: string;
  /** opaque names commits `rev-1`, `rev-2`, which the contract allows; otherwise they are 64 hex digits. */
  opaque: boolean;
  commits: Record<string, { parent?: string; files: Files }>;
  branches: Record<string, string>;
  change: { id: string; source: string; target: string; mergeCommit?: string; mergedHead?: string };
  item: { title: string; body: string };
  assignees: string[];
  checks: Record<string, Fact<CheckResult>>;
  mergeable: boolean | "unknown";
  /** down fails the checks reads with a failure worth retrying. */
  down: boolean;
  /** lose drops a merge's answer: `answer` after the merge happened, `merge` with no way to tell. */
  lose?: "answer" | "merge";
  /** merges is the head each merge asked for. */
  merges: string[];
}

const hash = (text: string) => sha256Hex(new TextEncoder().encode(text));

/** commit adds a commit holding `files` on top of `parent` and returns its ID. */
export function commit(forge: Forge, parent: string | undefined, files: Files): string {
  const count = Object.keys(forge.commits).length + 1;
  const id = forge.opaque ? `rev-${count}` : hash(JSON.stringify([parent, files, count]));
  forge.commits[id] = { ...(parent && { parent }), files };
  return id;
}

/** push commits `files` over a branch's tip. */
export function push(forge: Forge, branch: string, files: Files): string {
  const tip = forge.branches[branch]!;
  return (forge.branches[branch] = commit(forge, tip, { ...forge.commits[tip]!.files, ...files }));
}

/** tipOf is a branch's newest commit. */
export const tipOf = (forge: Forge, branch: string): string => forge.branches[branch]!;

/** ancestors lists a commit and every commit before it, newest first. */
function ancestors(forge: Forge, id: string): string[] {
  const parent = forge.commits[id]?.parent;
  return [id, ...(parent ? ancestors(forge, parent) : [])];
}

/** changed is what `head` changes since it left `base`: a three-dot compare. */
function changed(forge: Forge, base: string, head: string) {
  const onHead = new Set(ancestors(forge, head));
  const from = forge.commits[ancestors(forge, base).find((id) => onHead.has(id))!]!.files;
  const to = forge.commits[head]!.files;
  return Object.keys(to)
    .filter((path) => from[path] !== to[path])
    .sort()
    .map((path) => ({ path, before: from[path], after: to[path]! }));
}

/** forgeFiles lists the changed paths with each new blob ID. */
export const forgeFiles = (forge: Forge, base: string, head: string) =>
  changed(forge, base, head).map(({ path, after }) => ({ path, sha: hash(after) }));

/** forgeDiff is the change as a unified git diff, which every provider gives. */
export function forgeDiff(forge: Forge, base: string, head: string): string {
  return changed(forge, base, head)
    .map(({ path, before, after }) => {
      const added = before === undefined;
      const index = `index ${added ? "0000000" : hash(before)}..${hash(after)}`;
      const mode = added ? `new file mode 100644\n${index}` : `${index} 100644`;
      const sides = `--- ${added ? "/dev/null" : `a/${path}`}\n+++ b/${path}`;
      const hunk = added ? `@@ -0,0 +1 @@\n+${after}` : `@@ -1 +1 @@\n-${before}\n+${after}`;
      return `diff --git a/${path} b/${path}\n${mode}\n${sides}\n${hunk}\n`;
    })
    .join("");
}

/** newForge is a repository with an open change from `wboard-7` into `main`, its checks passed. */
export function newForge(over: Partial<Pick<Forge, "link" | "opaque">> = {}): Forge {
  const forge: Forge = {
    locator: "acme/app",
    link: "https://forge.test/acme/app/changes/9",
    opaque: false,
    commits: {},
    branches: {},
    change: { id: "9", source: "wboard-7", target: "main" },
    item: { title: "Make x", body: "x should be 1" },
    assignees: [],
    checks: {},
    mergeable: true,
    down: false,
    merges: [],
    ...over,
  };
  forge.branches.main = commit(forge, undefined, { "README.md": "app" });
  forge.branches["wboard-7"] = forge.branches.main;
  push(forge, "wboard-7", { "src/x.ts": "export const x = 1;" });
  return forge;
}
