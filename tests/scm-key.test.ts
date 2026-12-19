import { describe, expect, test } from "bun:test";
import { refKey, sameRef, sameRepository } from "@/core/scm/key.ts";
import type { RepoRef } from "@/core/scm/types.ts";

const github = { kind: "github", instance: "github.com" };
const repo: RepoRef = { repo: "repo_11111111-2222-3333-4444-555555555555", binding: { provider: github, id: "42" } };

describe("refKey", () => {
  test("key order does not matter", () => {
    const a = { repo, kind: "issue" as const, id: "1" };
    const b = { id: "1", kind: "issue" as const, repo: { binding: { id: "42", provider: github }, repo: repo.repo } };
    expect(refKey("work_item", a)).toBe(refKey("work_item", b));
  });

  test("kind, instance and case all matter", () => {
    const issue = { repo, kind: "issue" as const, id: "5" };
    expect(sameRef("work_item", issue, { ...issue, kind: "change" })).toBe(false);
    const other = { ...repo, binding: { provider: { kind: "github", instance: "ghe.example.com" }, id: "42" } };
    expect(sameRef("work_item", issue, { ...issue, repo: other })).toBe(false);
    expect(sameRef("revision", { repo, id: "abC" }, { repo, id: "abc" })).toBe(false);
    expect(sameRef("revision", { repo, id: "abc" }, { repo, id: "abc" })).toBe(true);
  });

  test("the type tag keeps types apart", () => {
    expect(refKey("change", { repo, id: "5" })).not.toBe(refKey("revision", { repo, id: "5" }));
    expect(refKey("work_item", { repo, kind: "change", id: "5" })).not.toBe(refKey("change", { repo, id: "5" }));
  });

  test("a reference with no provider throws the validator's reason", () => {
    const bad = { repo: { repo: repo.repo }, id: "5" } as never;
    expect(() => refKey("change", bad)).toThrow("change: repository reference has no binding");
  });
});

describe("dual-homed repository", () => {
  test("same repository through two bindings", () => {
    const gitlab: RepoRef = {
      repo: repo.repo,
      binding: { provider: { kind: "gitlab", instance: "gitlab.com" }, id: "9" },
    };
    expect(sameRef("repo", repo, gitlab)).toBe(false);
    expect(sameRepository(repo, gitlab)).toBe(true);
    expect(sameRepository(repo, { ...repo, repo: "repo_aaaaaaaa-2222-3333-4444-555555555555" })).toBe(false);
  });
});
