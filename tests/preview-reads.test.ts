import { describe, expect, test } from "bun:test";
import type { RepoId } from "@/core/scm/types.ts";
import { PREVIEW_READ_MS, previewNoter } from "@/hosted/preview-reads.ts";
import { GITHUB } from "@/core/scm/github.ts";
import { leaseRefusal } from "@/worker/lease-refusal.ts";
import type { PresenceRecord } from "@/presence/types.ts";
import { session } from "./fixtures/run-world.ts";

/** reader is a repository read that counts its calls and answers `repo`. */
function reader(repo: string | undefined = "repo_1") {
  const asked: string[] = [];
  const note = async (task: string) => (asked.push(task), repo as RepoId | undefined);
  return { asked, note };
}

describe("previews share a repository read (#250)", () => {
  test("twenty cards of one repository reuse a read that is back, until the time is up", async () => {
    const { asked, note } = reader();
    const now = { at: 0 };
    const previews = () =>
      Promise.all(Array.from({ length: 20 }, (_, i) => previewNoter(note, "a", () => now.at)(`acme/one#${i + 1}`)));
    await previewNoter(note, "a", () => now.at)("acme/one#1");
    expect(new Set(await previews())).toEqual(new Set(["repo_1" as RepoId]));
    now.at = PREVIEW_READ_MS - 1;
    await previews();
    expect(asked).toHaveLength(1);
    now.at = PREVIEW_READ_MS;
    await previewNoter(note, "a", () => now.at)("acme/one#1");
    await previews();
    expect(asked).toHaveLength(2);
  });

  test("another person or repository reads for itself", async () => {
    const { asked, note } = reader();
    await previewNoter(note, "b")("acme/two#1");
    await previewNoter(note, "c")("acme/two#1");
    await previewNoter(note, "b")("other/two#1");
    expect(asked).toHaveLength(3);
  });

  test("no preview waits on a read another one has in flight", async () => {
    let asked = 0;
    // The first read never settles, as one does when the request that made it has ended.
    const note = () => (asked++ ? Promise.resolve("repo_4" as RepoId) : new Promise<RepoId | undefined>(() => {}));
    void previewNoter(note, "e")("acme/four#1");
    expect(await previewNoter(note, "e")("acme/four#1")).toBe("repo_4" as RepoId);
  });

  test("a reused read still gives the provider's ID", async () => {
    const at = { provider: GITHUB, id: "101" };
    const note = previewNoter(async (_task, seen) => (seen?.(at), "repo_5" as RepoId), "f");
    const seen: unknown[] = [];
    await note("acme/five#1", (found) => seen.push(found));
    await note("acme/five#2", (found) => seen.push(found));
    expect(seen).toEqual([at, at]);
  });

  test("a read that gave nothing is not kept", async () => {
    const { asked, note } = reader("");
    const none = async (task: string) => void (await note(task));
    await previewNoter(none, "d")("acme/three#1");
    await previewNoter(none, "d")("acme/three#1");
    expect(asked).toHaveLength(2);
  });
});

describe("why a claimed work item refuses a Start (#250)", () => {
  const lease = (over: Partial<PresenceRecord>) =>
    ({ task: "acme/app#7", login: "bo", session: "box:human", expiresAt: 0, ...over }) as PresenceRecord;
  const ask = { task: "acme/app#7", pilot: "ada" };

  test("an ended run is not to be stopped, only freed", () => {
    const run = session({ id: "ws_done", state: "completed" });
    const said = leaseRefusal([lease({ session: "ws_done" })], ask, () => run);
    expect(said).toContain("run ws_done, which has ended");
    expect(said).toContain("bo can run `wboard release acme/app#7`");
    expect(said?.toLowerCase()).not.toContain("stop");
  });

  test("a live run may be of another repository, and says how to stop it", () => {
    const url = "https://platform.claude.com/session/1";
    const run = session({ id: "ws_live", state: "running", url });
    const said = leaseRefusal([lease({ session: "ws_live" })], ask, () => run);
    expect(said).toContain("another repository that had this name");
    expect(said).toContain(`the person who started it or an org admin can use Stop on its card (${url})`);
    expect(said).not.toContain("release");
    expect(said).not.toContain("retract");
  });

  test("a run proven to be of this repository is not said to be another's, and a host run is stopped there", () => {
    const run = session({ id: "ws_host", state: "running", kind: "local" });
    const said = leaseRefusal([{ ...lease({ session: "ws_host" }), sameRepository: true }], ask, () => run);
    expect(said).not.toContain("another repository");
    expect(said).toContain("the person who started it or an org admin can use Stop on its card, then start again");
  });

  test("someone else's own claim names who to ask", () => {
    expect(leaseRefusal([lease({})], ask, () => undefined)).toContain("ask them to run `wboard release acme/app#7`");
    expect(leaseRefusal([], ask, () => undefined)).toBeUndefined();
  });
});
