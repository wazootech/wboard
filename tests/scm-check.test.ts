import { describe, expect, test } from "bun:test";
import {
  changeRefProblem,
  idProblem,
  linkedIdentityRefProblem,
  providerProblem,
  repoRefProblem,
  revisionRefProblem,
  workItemRefProblem,
} from "@/core/scm/check.ts";

const provider = { kind: "github", instance: "github.com" };
const repo = { repo: "repo_11111111-2222-3333-4444-555555555555", binding: { provider, id: "42" } };
const identity = { profile: "prof_11111111-2222-3333-4444-555555555555", provider, account: "7" };

describe("provider identity is required", () => {
  test("a repo ref without binding or provider is refused", () => {
    expect(repoRefProblem({ repo: repo.repo })).toBe("repository reference has no binding");
    expect(repoRefProblem({ repo: repo.repo, binding: { id: "42" } })).toBe("repository reference has no provider");
    expect(repoRefProblem({ repo: repo.repo, binding: { provider: { instance: "github.com" }, id: "42" } })).toBe(
      "repository reference has a bad provider: provider kind is not a lower-case slug",
    );
    expect(providerProblem({ kind: "github" })).toBe("provider instance is not a lower-case host");
    expect(providerProblem({ instance: "github.com" })).toBe("provider kind is not a lower-case slug");
    expect(providerProblem(undefined)).toBe("provider is missing");
  });

  test("other references without a provider are refused", () => {
    const bare = { repo: repo.repo, id: "1" };
    expect(workItemRefProblem({ repo: { repo: repo.repo }, kind: "issue", id: "1" })).toBe(
      "work item: repository reference has no binding",
    );
    expect(workItemRefProblem({ ...bare, kind: "issue" })).toBe("work item: repository reference is not an object");
    expect(changeRefProblem({ ...bare })).toStartWith("change: ");
    expect(revisionRefProblem({ ...bare })).toStartWith("revision: ");
    expect(linkedIdentityRefProblem({ profile: identity.profile, account: "7" })).toBe(
      "linked identity has no provider",
    );
    expect(workItemRefProblem({ kind: "issue", id: "1" })).toBe("work item reference has no repository");
  });

  test("bare strings, numbers and null are refused as every type", () => {
    for (const v of ["owner/repo#123", "a".repeat(40), 123, null]) {
      for (const check of [repoRefProblem, workItemRefProblem, changeRefProblem, revisionRefProblem]) {
        expect(check(v)).toContain("is not an object");
      }
      expect(linkedIdentityRefProblem(v)).toBe("linked identity is not an object");
    }
  });
});

describe("malformed parts are refused", () => {
  test("kind and instance shapes", () => {
    expect(providerProblem({ kind: "GitHub", instance: "github.com" })).toBe("provider kind is not a lower-case slug");
    expect(providerProblem({ kind: "git hub", instance: "github.com" })).toBe("provider kind is not a lower-case slug");
    expect(providerProblem({ kind: "github", instance: "github.com/x" })).toBe(
      "provider instance is not a lower-case host",
    );
    expect(providerProblem({ ...provider, extra: 1 })).toBe("provider has an extra key extra");
  });

  test("each missing or malformed part has its own reason", () => {
    const b = repo.binding;
    expect(repoRefProblem({ binding: b })).toBe("repository reference has no repository ID");
    expect(repoRefProblem({ repo: "repo_x", binding: b })).toBe("repository reference ID is not repo_<uuid>");
    expect(repoRefProblem({ repo: repo.repo, binding: { provider } })).toBe(
      "repository reference has a bad binding ID: ID is not a string",
    );
    expect(repoRefProblem({ repo: repo.repo, binding: { provider: { ...provider, kind: "GitHub" }, id: "1" } })).toBe(
      "repository reference has a bad provider: provider kind is not a lower-case slug",
    );
    expect(repoRefProblem({ repo: repo.repo, binding: { ...b, locator: "o/r" } })).toBe(
      "repository reference holds a locator",
    );
    expect(workItemRefProblem({ repo, kind: "issue" })).toBe(
      "work item reference has an invalid ID: ID is not a string",
    );
    expect(changeRefProblem({ repo })).toBe("change reference has an invalid ID: ID is not a string");
    expect(revisionRefProblem({ repo, id: "a".repeat(201) })).toBe(
      "revision reference has an invalid ID: ID is over 200 characters",
    );
    expect(linkedIdentityRefProblem({ provider, account: "7" })).toBe("linked identity has no profile");
    expect(linkedIdentityRefProblem({ profile: identity.profile, provider })).toBe(
      "linked identity has a bad account: ID is not a string",
    );
    expect(linkedIdentityRefProblem({ ...identity, provider: { ...provider, url: "x" } })).toBe(
      "linked identity has a bad provider: provider has an extra key url",
    );
  });

  test("an unknown work item kind", () => {
    expect(workItemRefProblem({ repo, kind: "pr", id: "1" })).toBe("work item reference has an unknown kind");
  });

  test("locators, URLs and logins are refused", () => {
    for (const key of ["locator", "url", "owner", "name"]) {
      expect(workItemRefProblem({ repo, kind: "issue", id: "1", [key]: "x" })).toBe(
        "work item reference holds a locator",
      );
      expect(changeRefProblem({ repo, id: "1", [key]: "x" })).toBe("change reference holds a locator");
      expect(revisionRefProblem({ repo, id: "1", [key]: "x" })).toBe("revision reference holds a locator");
      expect(repoRefProblem({ ...repo, [key]: "x" })).toBe("repository reference holds a locator");
    }
    expect(linkedIdentityRefProblem({ ...identity, login: "octocat" })).toBe("linked identity holds a login");
  });
});

describe("well-formed references pass", () => {
  test("each type, including a non-GitHub provider and GitLab-style numbering", () => {
    const gitlab = {
      repo: repo.repo,
      binding: { provider: { kind: "gitlab", instance: "gitlab.example.com" }, id: "9" },
    };
    expect(providerProblem(provider)).toBeUndefined();
    expect(repoRefProblem(repo)).toBeUndefined();
    expect(repoRefProblem(gitlab)).toBeUndefined();
    expect(workItemRefProblem({ repo: gitlab, kind: "issue", id: "5" })).toBeUndefined();
    expect(workItemRefProblem({ repo: gitlab, kind: "change", id: "5" })).toBeUndefined();
    expect(changeRefProblem({ repo, id: "5" })).toBeUndefined();
    expect(revisionRefProblem({ repo, id: "a".repeat(40) })).toBeUndefined();
    expect(linkedIdentityRefProblem(identity)).toBeUndefined();
  });
});

describe("idProblem", () => {
  test("refuses bad IDs", () => {
    expect(idProblem("")).toBe("ID is empty");
    expect(idProblem("a".repeat(201))).toBe("ID is over 200 characters");
    expect(idProblem("a b")).toBe("ID has whitespace or a control character");
    expect(idProblem("a\u0000b")).toBe("ID has whitespace or a control character");
    expect(idProblem("\ud800")).toBe("ID is ill-formed");
    expect(idProblem(5)).toBe("ID is not a string");
  });

  test("accepts a SHA and a number string", () => {
    expect(idProblem("a".repeat(40))).toBeUndefined();
    expect(idProblem("12345")).toBeUndefined();
  });
});
