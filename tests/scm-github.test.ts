import { describe, expect, test } from "bun:test";
import { GITHUB, githubWorkItem } from "@/core/scm/github.ts";
import { sameRef } from "@/core/scm/key.ts";
import { refKey } from "@/core/scm/key.ts";
import type { RepoRef } from "@/core/scm/types.ts";
import { parseTaskId, taskId } from "@/core/task.ts";

const bound: RepoRef = { repo: "repo_11111111-2222-3333-4444-555555555555", binding: { provider: GITHUB, id: "42" } };

describe("githubWorkItem", () => {
  test("builds a canonical reference with one lookup", () => {
    const calls: string[] = [];
    const result = githubWorkItem("Owner/Repo#12", "change", (l) => (calls.push(l), bound));
    expect(calls).toEqual(["owner/repo"]);
    if (!result.ok) throw new Error(result.reason);
    expect(result.ref.repo.binding.provider).toEqual(GITHUB);
    expect(result.ref.id).toBe("12");
    expect(result.ref.kind).toBe("change");
    const key = refKey("work_item", result.ref);
    expect(key).not.toContain("owner");
    expect(key).not.toContain("#");
  });

  test("a rename gives an equal reference", () => {
    const a = githubWorkItem("owner/repo#12", "issue", () => bound);
    const b = githubWorkItem("newowner/renamed#12", "issue", () => bound);
    if (!a.ok || !b.ok) throw new Error("expected refs");
    expect(sameRef("work_item", a.ref, b.ref)).toBe(true);
  });

  test("failures give a reason and never throw", () => {
    const gitlab: RepoRef = {
      ...bound,
      binding: { provider: { kind: "gitlab", instance: "gitlab.com" }, id: "9" },
    };
    expect(githubWorkItem("nonsense", "issue", () => bound)).toEqual({
      ok: false,
      reason: "not an owner/repo#number reference",
    });
    expect(githubWorkItem("a/b#1", "issue", () => undefined)).toEqual({
      ok: false,
      reason: "no repository bound to a/b on this board",
    });
    expect(githubWorkItem("a/b#1", "issue", () => gitlab)).toEqual({ ok: false, reason: "a/b is not bound to GitHub" });
  });
});

describe("existing task ids are unchanged", () => {
  test("taskId and parseTaskId", () => {
    expect(taskId("Owner/Repo", 3)).toBe("owner/repo#3");
    expect(parseTaskId(" Owner/Repo#3 ")).toEqual({ id: "owner/repo#3", owner: "owner", repo: "repo", number: 3 });
  });
});
