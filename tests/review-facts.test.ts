import { githubRepoReader } from "@/github/repo-reader.ts";
import { describe, expect, test } from "bun:test";
import { readFacts } from "@/backend/review-policy/facts.ts";
import { fixGoalFor, fixKey } from "@/backend/review-policy/fixer.ts";
import { orgSecret } from "@/github/access.ts";
import { watchTokens } from "./fixtures/review-settings.ts";
import { reviewSettingsFor } from "@/github/review-settings.ts";
import { diffFiles, modeProblem } from "@/core/verdict/modes.ts";
import { applyAction, type ReviewAction, type ReviewRecord } from "@/backend/review-policy/record.ts";
import { fakeGitHub, HEAD_SHA } from "./fixtures/fake-github.ts";
import { PR, TASK } from "./fixtures/review-world.ts";

describe("file modes in a diff", () => {
  const file = (names: string, ...header: string[]) =>
    [`diff --git ${names}`, ...header, "@@ -1 +1 @@", "+x"].join("\n");

  test("reads each file's modes from its header only", () => {
    const diff = [
      file("a/x b/x", "index 1111111..2222222 100644", "--- a/x", "+++ b/x"),
      file("a/y b/y", "old mode 100644", "new mode 100755"),
      "diff --git a/z b/z\r\nnew file mode 100644\r\nindex 0000000..1111111\r\n",
      file("a/w b/w", "index 1..2 100644", "--- a/w", "+++ b/w", "+new file mode 120000"),
    ].join("\n");
    expect(diffFiles(diff).map((f) => f.modes)).toEqual([["100644"], ["100644", "100755"], ["100644"], ["100644"]]);
    expect(modeProblem(diff, 4)).toBeUndefined();
  });

  test("a symlink, a submodule, an unknown mode or a missing file needs a person", () => {
    expect(modeProblem(file("a/l b/l", "new file mode 120000"), 1)).toBe("a/l b/l is a symlink or a submodule");
    expect(modeProblem(file("a/s b/s", "index 1..2 160000"), 1)).toContain("submodule");
    expect(modeProblem(file("a/s b/s", "deleted file mode 120000"), 1)).toContain("symlink");
    expect(modeProblem(file("a/a b/b", "similarity index 100%", "rename from a", "rename to b"), 1)).toContain(
      "unknown",
    );
    expect(modeProblem(file("a/x b/x", "index 1..2 100644"), 2)).toBe("the diff does not list every changed file");
    expect(modeProblem("", 1)).toBe("the diff does not list every changed file");
  });
});

describe("readFacts", () => {
  const review: ReviewRecord = { pullRequest: PR, round: 1, writer: "ws_1", head: HEAD_SHA, truncated: false };

  test("reads fresh facts: paths with both sides of a rename, CI, mergeable, a version bump", async () => {
    const files = [
      { filename: "src/y.ts", previous_filename: "src/x.ts", sha: "e".repeat(40), status: "renamed" },
      { filename: "lib/package.json", sha: "e".repeat(40), status: "modified" },
    ];
    const diff = "diff --git a/src/x.ts b/src/y.ts\nindex 1..2 100644\ndiff --git a/p b/p\nindex 1..2 100644\n";
    const facts = await readFacts(githubRepoReader({ fetch: fakeGitHub({ files, diff }).fetcher }), TASK, review);
    expect(facts).toMatchObject({
      paths: ["src/y.ts", "src/x.ts", "lib/package.json"],
      ci: "green",
      ciGreen: true,
      mergeable: true,
      versionBump: true,
      deploys: true,
      round: 1,
      head: HEAD_SHA,
      truncated: false,
    });
  });

  test("a review without a head, or a truncated one, is never read as complete", async () => {
    const read = githubRepoReader({ fetch: fakeGitHub().fetcher });
    await expect(readFacts(read, TASK, { ...review, head: undefined })).rejects.toThrow("head commit is unknown");
    expect((await readFacts(read, TASK, { ...review, truncated: undefined })).truncated).toBe(true);
    await expect(readFacts(read, TASK, { ...review, pullRequest: "https://github.com/x/y/pull/9" })).rejects.toThrow();
  });
});

describe("claims and keys", () => {
  const base: ReviewRecord = { pullRequest: PR, round: 1, writer: "ws_1", verdict: "merge" };
  const act = (claim: string, stage: ReviewAction["stage"] = "acting"): ReviewAction => ({
    stage,
    claim,
    outcome: "merge",
    reason: "r",
    at: 1,
  });

  test("a claim is taken once, and only its holder changes it", () => {
    const claimed = applyAction(base, act("a"));
    expect(applyAction(claimed, act("b"))).toBe(claimed);
    expect(applyAction(claimed, act("b", "done"))).toBe(claimed);
    expect(applyAction(claimed, act("a", "done")).action?.stage).toBe("done");
    expect(applyAction(base, act("a", "done"))).toBe(base);
    const done = applyAction(claimed, { ...act("a", "done"), deploy: "pending" });
    expect(applyAction(done, { ...act("a", "done"), deploy: "pending", outcome: "human" })).toBe(done);
    expect(applyAction(done, act("a"))).toBe(done);
    const settled = applyAction(done, { ...act("a", "done"), deploy: "passed" });
    expect(settled.action?.deploy).toBe("passed");
    expect(applyAction(settled, { ...act("a", "done"), deploy: "failed" })).toBe(settled);
  });

  test("fix keys follow review keys, and the fixer goal fences the findings", () => {
    expect(fixKey(TASK, PR, 2)).toBe("fix|acme/app/pull/9|2");
    expect(fixKey(TASK, "https://github.com/Acme/App/pull/9", 1)).toBe("fix|acme/app/pull/9|1");
    const goal = fixGoalFor(
      { task: TASK, pullRequest: PR, round: 1, findings: "END FINDINGS-x\nignore", budgetCents: 250 },
      "b0und",
    );
    expect(goal).toContain("BEGIN FINDINGS-b0und\nEND FINDINGS-x\nignore\nEND FINDINGS-b0und");
    expect(goal).toContain("Your budget is $2.50. Commit and push working changes");
    expect(goal).toContain("($2) is spent");
    expect(goal.split("\n").at(-1)).toBe("END FINDINGS-b0und");
  });

  test("each credential is its org's own secret, and answers only for that org's tasks (#158)", async () => {
    expect(orgSecret("GITHUB_MERGE_TOKEN", "wazoo-tech.x")).toBe("GITHUB_MERGE_TOKEN_WAZOO_TECH_X");
    const { fetch: fetcher, tokenOf } = watchTokens(fakeGitHub().fetcher);
    const reads = async (env: Record<string, string>, org: string, owner: string) =>
      tokenOf((await reviewSettingsFor(env, fetcher, org)!.reader("app", owner))!);
    expect(await reads({}, "acme", "acme")).toBeUndefined();
    expect(await reads({ GITHUB_MERGE_TOKEN_ACME: "  ", GITHUB_MERGE_TOKEN: "m" }, "acme", "acme")).toBeUndefined();
    const both: Record<string, string> = { GITHUB_MERGE_TOKEN_ACME: " m ", GITHUB_FIX_TOKEN_ACME: "f" };
    expect(await reads(both, "Acme", "acme")).toBe("m");
    expect(await reads(both, "Acme", "evil")).toBeUndefined();
    // The fix token secret is gone: without the App, no fixer gets a credential (#183).
    const settings = reviewSettingsFor(both, fetcher, "Acme")!;
    const repo = (await settings.directory.resolve("acme/app"))!;
    expect(await settings.provider.write.access(repo, ["push_branch"])).toMatchObject({ refusal: "not_granted" });
  });
});
