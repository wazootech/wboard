import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { INSIDE } from "@/backend/our-words.ts";
import { GITHUB_UNREAD } from "@/core/scm/note.ts";
import { isTransient } from "@/core/scm/transient.ts";
import { createGitHub } from "@/github/client.ts";
import { fetchBoardConfig } from "@/hosted/board-config.ts";
import { hostStart } from "@/hosted/host-start.ts";
import { livePatch } from "@/hosted/waiver-live.ts";
import { NDJSON } from "@/web/ndjson.ts";
import { boardWords } from "@/web/ndjson.ts";
import { handle } from "@/web/server.ts";
import { answerTasks } from "@/worker/board-object.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { decide } from "@/worker/review-decide.ts";
import { hostWorld, TASK } from "./fixtures/host-world.ts";
import { reviewed } from "./fixtures/review-acting.ts";

const RAW = "SQLITE_ERROR: network table at org_123";
const rejected = () => Promise.reject(new Error(RAW));
const UNREAD = `GitHub could not be reached or read; try again shortly`;

let logged: ReturnType<typeof spyOn<Console, "error">>;
beforeAll(() => void (logged = spyOn(console, "error").mockImplementation(() => {})));
afterAll(() => logged.mockRestore());

/** acted is the reason on a review's card after its reviewer said `verdict` and one provider write failed. */
async function acted(verdict: "merge" | "iterate", write: "merge" | "access"): Promise<string | undefined> {
  const r = await reviewed();
  (r.deps.review!.provider.write as unknown as Record<string, unknown>)[write] = rejected;
  r.say("fake_2", verdict);
  await syncOrg(r.deps);
  return r.action()?.reason;
}

/** judged is what decide says of a review whose reading is `reading`. */
async function judged(review: object, reading: object): Promise<string | undefined> {
  const deps = { internal: { get: async () => ({ review: {} }) } };
  const reviewer = { id: "ws_rv", task: TASK, review };
  const asked = [deps, {}, reviewer, reading, false] as unknown as Parameters<typeof decide>;
  return (await decide(...asked))?.decision.reason;
}

/** hostReason is the reason on a host run whose start failed. */
async function hostReason(): Promise<string | undefined> {
  const w = hostWorld(() => "");
  const place = { login: "ada", machine: "box", harness: "claude-code" };
  w.starts.adapter = { ...w.starts.adapter, start: rejected };
  await hostStart(w.starts, place, TASK).catch(() => {});
  return w.records()[0]?.reason;
}

/** streamed is a board's answer to a page that takes JSON lines, when its read failed. */
async function streamed(): Promise<string> {
  const request = new Request("https://b/api/board", { headers: { accept: NDJSON } });
  return (await handle(request, { board: rejected, words: boardWords })).text();
}

/** cached is a board object's answer when its cache failed. */
async function cached(): Promise<string> {
  const body = JSON.stringify({ config: {} });
  const request = new Request("https://board.internal/tasks", {
    method: "POST",
    headers: { authorization: "bearer t" },
    body,
  });
  return (await answerTasks(request, { read: rejected } as never)).text();
}

const unread = () =>
  livePatch({ task: TASK, done: "https://github.com/acme/app/pull/9" }, {
    directory: { resolve: rejected },
  } as never).then(
    () => undefined,
    (error: Error) => error.message,
  );

test.each<[string, () => Promise<string | undefined>, string]>([
  ["a waiver's live patch", unread, `no live patch identity: ${UNREAD}`],
  ["a streamed board", streamed, "the board could not be read"],
  ["a cached board", cached, "the board could not be read"],
  ["a host Start", hostReason, "the run did not start; try Start again"],
  ["a fix credential", () => acted("iterate", "access"), `wboard could not get a fix credential: ${UNREAD}`],
  ["a failed action", () => acted("merge", "merge"), `acting on the review failed: ${INSIDE}`],
  ["a failed read", () => judged({}, { error: new Error(RAW) }), `wboard could not read the pull request: ${UNREAD}`],
  ["a failed verdict", () => judged({ verdictRecord: "due" }, { facts: undefined }), "could not check the verdict"],
])("%s says wboard's words", async (_name, run, words) => {
  const said = await run();
  expect(said).toContain(words);
  expect(said).not.toContain("SQLITE");
});

test("a GitHub call with no answer names GitHub where it was made, and stays worth retrying", async () => {
  const fetch = () => Promise.reject(new TypeError("socket hang up"));
  for (const call of [() => createGitHub("t", fetch).graphql("q", {}), () => fetchBoardConfig("unheard", "t", fetch)]) {
    const error = (await call().catch((e: unknown) => e)) as Error;
    expect(error.message).toBe(GITHUB_UNREAD);
    expect(isTransient(error)).toBe(true);
    expect(boardWords(error)).toBe(GITHUB_UNREAD);
  }
});
