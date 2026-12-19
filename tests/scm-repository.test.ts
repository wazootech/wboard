import { describe, expect, test } from "bun:test";
import { refKey } from "@/core/scm/key.ts";
import { mintRepoId, relocate, repoRefOf, repositoryProblem } from "@/core/scm/repository.ts";
import type { BindingRef, Repository } from "@/core/scm/types.ts";

const gh: BindingRef = { provider: { kind: "github", instance: "github.com" }, id: "42" };
const gl: BindingRef = { provider: { kind: "gitlab", instance: "gitlab.com" }, id: "9" };

function repository(): Repository {
  return {
    id: mintRepoId("11111111-2222-3333-4444-555555555555"),
    bindings: [{ ref: gh, locator: "owner/repo", url: "https://github.com/owner/repo", boundAt: 1 }],
    governing: { work_items: gh, changes: gh, definition: gh },
    createdAt: 1,
  };
}

describe("mintRepoId", () => {
  test("matches the shape and differs per call", () => {
    expect(mintRepoId()).toMatch(/^repo_[0-9a-f-]{36}$/);
    expect(mintRepoId()).not.toBe(mintRepoId());
  });

  test("a malformed UUID throws", () => {
    expect(() => mintRepoId("nope")).toThrow("repository ID is not repo_<uuid>");
  });
});

describe("repositoryProblem", () => {
  test("each reason", () => {
    const base = repository();
    expect(repositoryProblem({ ...base, bindings: [] })).toBe("repository has no bindings");
    expect(repositoryProblem({ ...base, bindings: [...base.bindings, ...base.bindings] })).toBe(
      "repository has a duplicate binding",
    );
    const { definition: _, ...rest } = base.governing;
    expect(repositoryProblem({ ...base, governing: rest })).toBe("repository has no governing binding for definition");
    expect(repositoryProblem({ ...base, governing: { ...base.governing, changes: gl } })).toBe(
      "repository governs changes by a binding it does not have",
    );
  });

  test("malformed input returns a reason and never throws", () => {
    const base = repository();
    const none = { provider: {}, id: "" };
    expect(repositoryProblem(null)).toBe("repository is not an object");
    expect(repositoryProblem({ ...base, id: undefined })).toBe("repository has no repository ID");
    expect(repositoryProblem({ ...base, id: "repo_x" })).toBe("repository ID is not repo_<uuid>");
    expect(repositoryProblem({ bindings: [null] })).toContain("repository has no repository ID");
    expect(repositoryProblem({ ...base, bindings: [null] })).toBe("repository binding has no binding");
    expect(repositoryProblem({ ...base, bindings: [{}] })).toBe("repository binding has no binding");
    expect(
      repositoryProblem({
        id: base.id,
        bindings: [{ ref: none }],
        governing: { work_items: none, changes: none, definition: none },
      }),
    ).toBe("repository binding has a bad provider: provider kind is not a lower-case slug");
    expect(repositoryProblem({ ...base, governing: { ...base.governing, changes: "x" } })).toBe(
      "repository governing changes has no binding",
    );
  });

  test("valid single and dual-homed repositories", () => {
    const base = repository();
    expect(repositoryProblem(base)).toBeUndefined();
    const dual: Repository = {
      ...base,
      bindings: [...base.bindings, { ref: gl, locator: "g/r", url: null, boundAt: 2 }],
      governing: { work_items: gl, changes: gh, definition: gh },
    };
    expect(repositoryProblem(dual)).toBeUndefined();
  });
});

describe("rename and transfer", () => {
  test("relocate changes only the locator and URL", () => {
    const base = repository();
    const ref = repoRefOf(base, gh);
    const key = refKey("repo", ref);
    const moved = relocate(base, gh, "newowner/renamed", "https://github.com/newowner/renamed");
    expect(moved.bindings[0]?.locator).toBe("newowner/renamed");
    expect(moved.bindings[0]?.url).toBe("https://github.com/newowner/renamed");
    expect(moved.bindings[0]?.boundAt).toBe(1);
    expect(moved.id).toBe(base.id);
    expect(moved.governing).toEqual(base.governing);
    expect(refKey("repo", repoRefOf(moved, gh))).toBe(key);
    expect(base.bindings[0]?.locator).toBe("owner/repo");
  });

  test("a dual-homed rename leaves the other binding and every key unchanged", () => {
    const base = repository();
    const dual: Repository = {
      ...base,
      bindings: [...base.bindings, { ref: gl, locator: "g/r", url: null, boundAt: 2 }],
    };
    const keys = (r: Repository) => [
      refKey("repo", repoRefOf(r, gh)),
      refKey("repo", repoRefOf(r, gl)),
      refKey("work_item", { repo: repoRefOf(r, gl), kind: "issue", id: "5" }),
    ];
    const moved = relocate(dual, gl, "g/renamed", "https://gitlab.com/g/renamed");
    expect(moved.bindings[1]?.locator).toBe("g/renamed");
    expect(moved.bindings[0]).toEqual(dual.bindings[0]);
    expect(keys(moved)).toEqual(keys(dual));
  });

  test("an unknown binding throws", () => {
    expect(() => repoRefOf(repository(), gl)).toThrow();
    expect(() => relocate(repository(), gl, "x/y", null)).toThrow();
  });
});
