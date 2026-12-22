import { describe, expect, test } from "bun:test";
import { UNCONFIRMED_MERGE } from "@/core/log/override.ts";
import { profileProblem } from "@/core/scm/capability.ts";
import { repoRefProblem } from "@/core/scm/check.ts";
import { isTransient } from "@/core/scm/transient.ts";
import { forgeSubject, githubSubject, NOWHERE, type Subject } from "./fixtures/contract-providers.ts";

async function open(subject: Subject) {
  const repo = (await subject.directory.resolve("acme/app"))!;
  const { read, write } = subject.provider;
  const change = { repo, id: "9" };
  const view = await read.readChange(change);
  const merge = (expect = subject.head(), id = "9") =>
    write.merge({ change: { repo, id }, expect: { repo, id: expect } });
  return { repo, read, write, change, view, merge };
}

/** lasting is true for a rejection that waiting would not help. */
const lasting = (read: Promise<unknown>) =>
  read.then(
    () => false,
    (error: unknown) => !isTransient(error),
  );

for (const [name, make] of [
  ["GitHub's adapter", githubSubject],
  ["the fake provider", forgeSubject],
] as const) {
  describe(`the source-control contract on ${name} (#251)`, () => {
    test("its profile, references and reads of an open change", async () => {
      const subject = make();
      const { repo, read, change, view } = await open(subject);
      expect(profileProblem(subject.provider.profile)).toBeUndefined();
      expect(repoRefProblem(repo)).toBeUndefined();
      expect(subject.directory.locatorOf(repo)).toBe("acme/app");
      expect(view).toMatchObject({ status: "open", source: "wboard-7", target: "main", targetIsDefault: true });
      expect([view.fromFork, view.pin.head.id]).toEqual([false, subject.head()]);
      expect(view.evaluation.mergeable).toEqual({ state: "present", value: true });
      expect((await read.readPatch(view.pin)).paths).toEqual(["src/x.ts"]);
      expect(await read.readDiff(view.pin)).toContain("+export const x = 1;");
      expect(await read.readChangedFiles(view.pin, 1)).toMatchObject({ value: { paths: ["src/x.ts"] } });
      expect((await read.readChangedFiles(view.pin, 2)).state).toBe("unknown");
      expect((await read.readBranchTip(repo, "main")).state).toBe("present");
      expect(await read.readRequiredChecks(change)).toEqual({ state: "present", value: 1 });
    });

    test.each(["passed", "failed", "pending"] as const)("checks read as %s", async (result) => {
      const subject = make();
      subject.checks(result);
      const { read, view } = await open(subject);
      expect(await read.readChecks(view.pin.head, "main")).toEqual({ state: "present", value: result });
    });

    test("what it does not have is never passed, merged or worth retrying", async () => {
      const { repo, read, view, merge } = await open(make());
      const nowhere = { repo, id: NOWHERE };
      const checks = await read.readChecks(nowhere, "main").catch(() => ({ state: "unknown" }));
      expect(checks.state).toBe("unknown");
      expect(await lasting(read.readDiff({ ...view.pin, head: nowhere }))).toBe(true);
      expect(await lasting(read.readChange({ repo, id: "8" }))).toBe(true);
      expect(await merge(undefined, "8")).toMatchObject({ ok: false, refusal: "refused" });
      expect(await merge(NOWHERE)).toMatchObject({ ok: false, refusal: "refused" });
    });

    test.each(["unmergeable", "refuse"] as const)("a merge is refused: %s", async (how) => {
      const subject = make();
      subject[how]();
      const { read, change, merge } = await open(subject);
      expect(await merge()).toMatchObject({ ok: false, refusal: "refused" });
      expect((await read.readChange(change)).status).toBe("open");
    });

    test("a merge at the head happens once", async () => {
      const { read, change, merge } = await open(make());
      expect(await merge()).toMatchObject({ ok: true });
      expect((await read.readChange(change)).status).toBe("merged");
      expect(await merge()).toMatchObject({ ok: false, refusal: "refused" });
    });

    test("a lost merge answer is read back before it is called failed", async () => {
      const subject = make();
      subject.lose("answer");
      const { read, change, merge } = await open(subject);
      const answer = await merge();
      expect(answer).toMatchObject({ ok: true });
      const merged = (await read.readChange(change)).merge;
      expect(answer).toMatchObject({ value: { id: merged?.sha } });
    });

    test.each(["merge", "readback"] as const)("a lost %s that cannot be confirmed says so", async (what) => {
      const subject = make();
      subject.lose(what);
      const { merge } = await open(subject);
      expect(await merge()).toEqual({ ok: false, refusal: "unavailable", detail: UNCONFIRMED_MERGE });
    });

    test("a free item is assigned once", async () => {
      const { repo, write } = await open(make());
      const item = { repo, kind: "issue" as const, id: "7" };
      const assign = () => write.assign({ item, account: "ada", handle: "ada", onlyIfFree: true });
      expect([await assign(), await assign()]).toMatchObject([
        { value: { assigned: true } },
        { value: { assigned: false } },
      ]);
    });
  });
}
