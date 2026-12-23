import { expect, spyOn, test } from "bun:test";
import Anthropic from "@anthropic-ai/sdk";
import { hostMeta } from "@/backend/host-adapter.ts";
import { INSIDE, ourWords } from "@/backend/our-words.ts";
import { withFailures } from "@/core/board.ts";
import type { RunRecord } from "@/core/run.ts";
import { hostedBoard } from "@/hosted/board.ts";
import { readTaskFailures } from "@/hosted/spend.ts";
import { LOST, REASON_MAX } from "@/presence/run-wire.ts";
import { bindingKey } from "@/core/scm/check.ts";
import * as hostFailures from "@/core/scm/host-failures.ts";
import { githubWords } from "@/core/scm/note.ts";
import { GITHUB } from "@/core/scm/github.ts";
import type { BoardView } from "@/web/server.ts";
import type { PresenceStub } from "@/worker/route.ts";
import { failureLines, NOT_SHOWN, shownReason } from "@/worker/run-failure.ts";
import { handleRuns } from "@/worker/runs-route.ts";
import { item } from "./fixtures/card-world.ts";
import { session, world } from "./fixtures/run-world.ts";
import { waiverPage } from "./fixtures/waiver-card.ts";

const TASK = "acme/app#7";
const run = (id: string, over: Partial<RunRecord>) => session({ id, task: TASK, ...over });
const failed = run("ws_1", { state: "failed", reason: LOST });
/** whys is each work item's line, without the repository it is of. */
const whys = (runs: RunRecord[]) => Object.fromEntries(Object.entries(failureLines(runs)).map(([k, v]) => [k, v.why]));

test("only wboard's own sentences show as stored, and other text never reaches a card (#536)", () => {
  for (const ours of [
    LOST,
    "the host never took the run",
    "the host desk.local was gone for 30 minutes without a word: the host never took the run",
    "this host has no headless command for codex; add host.runs.codex to wboard.yml",
    "the session never started",
  ])
    expect(shownReason(ours)).toBe(ours);
  // Each sentence ends where wboard's ends: nothing may follow it.
  for (const longer of [
    "the host desk was gone for 30 minutes without a word C:\\x",
    "the host desk is not connected C:\\x",
    "this host has no headless command for codex; add host.runs.codex to wboard.yml C:\\x",
    "this host runs only ada's runs C:\\x",
    "the run did not start C:\\x",
    "codex ended in an error (exit code 1) C:\\x",
    "retries_exhausted C:\\x",
    "budget_reached C:\\x",
    "refusal C:\\x",
    "x: command not found C:\\x",
  ])
    expect(shownReason(longer)).toBe(NOT_SHOWN);
  const exited = "claude-code ended in an error (exit code 1)";
  expect(shownReason(exited, "desk.local")).toBe(`${exited}; the log on desk.local says why`);
  expect(shownReason(exited)).toBe(exited);
  for (const name of ["C:\\Users\\ada", "desk says: run this", "desk\n"])
    expect(shownReason("raw", name)).toBe("the log on its host says why");
  expect(shownReason("no checkout of app at C:\\Users\\ada\\repos\\app")).toBe(NO_CHECKOUT);
  expect(shownReason("could not create the worktree: fatal: secret")).toBe(GIT_FAILED);
  expect(shownReason("retries_exhausted")).toBe("the model provider kept failing, and the run gave up");
  for (const raw of ["org_123 is rate limited", "the host a b is not connected", "error", undefined])
    expect(shownReason(raw)).toBe(NOT_SHOWN);
});

test("a host's raw git error never reaches the card: its host's log is named instead (#536)", () => {
  const key = ["sk", "ant", "made", "up"].join("-");
  const path = "C:\\Users\\ada\\repos\\app";
  const meta = hostMeta({ login: "ada", machine: "desk", harness: "claude-code" });
  const shown = (reason: string, nativeId = "n_1") =>
    whys([run("ws_1", { state: "failed", reason, meta, nativeId })])[TASK];
  const raw = `fatal: unable to access 'https://x:${key}@github.com/acme/app': ${path}`;
  expect(shown(raw)).toBe("the log on desk says why");
  expect(shown(`could not fetch the pull request: ${raw}`)).toBe("the log on desk says why");
  expect(shown(`could not create the worktree: ${raw}`)).toBe(GIT_FAILED);
  expect(shown(LOST)).toBe(LOST);
  // A Start that failed on the server never reached the machine, so none is named.
  expect(shown("D1_ERROR: database is locked", "")).toBe(NOT_SHOWN);
});

test("the latest writer's failure shows until a run starts or succeeds, and never for a person's Stop (#536)", () => {
  const after = (over: Partial<RunRecord>) => whys([failed, run("ws_2", over)])[TASK];
  expect(whys([failed])).toEqual({ [TASK]: LOST });
  // A fix's and a review's failures are on the review line, not this one.
  for (const other of [{ fixes: {} as RunRecord["fixes"] }, { review: {} as RunRecord["review"] }])
    expect(failureLines([run("ws_3", { state: "failed", reason: LOST, ...other })])).toEqual({});
  expect(after({ state: "starting" })).toBeUndefined();
  expect(after({ state: "completed" })).toBeUndefined();
  expect(after({ state: "stopped", reason: "retraction" })).toBeUndefined();
  expect(after({ state: "failed", reason: "retraction: stopping it failed for 60 minutes" })).toBeUndefined();
  expect(after({ state: "lost", reason: "its lease lapsed without a heartbeat" })).toBe(
    "its lease lapsed without a heartbeat",
  );
  // A failed review says so on its own line, and leaves the writer's.
  expect(after({ state: "failed", reason: "x", review: {} as RunRecord["review"] })).toBe(LOST);
});

test("the board reads the lines from the org's run registry, and a pull request takes one away (#536)", async () => {
  const runs = world().sessions;
  runs.add(failed);
  const presence = { fetch: (request: Request) => handleRuns(request, runs) } as unknown as PresenceStub;
  const { data } = await readTaskFailures("acme", presence);
  expect(data).toEqual(new Map([[TASK, { why: LOST }]]));
  const card = (task: object) => ({ task: { id: "Acme/App#7", ...task }, column: "todo" }) as never;
  const shown = (task: object, lines = data) =>
    withFailures([{ name: "todo", cards: [card(task)] }], lines)[0]!.cards[0]!.failed;
  expect(shown({})).toBe(LOST);
  expect(shown({ pull: { head: "a" } })).toBeUndefined();
  // A new repository under an old name does not take over the old one's failure.
  const keys = [bindingKey({ provider: GITHUB, id: "1" })];
  const old = failureLines([failed], () => ({ repo: "repo_1", keys }));
  const stored = new Map(Object.entries(old));
  expect(shown({ repoId: "1" }, stored)).toBe(LOST);
  expect(shown({ repoId: "2" }, stored)).toBeUndefined();
});

test("the registry reads its runs in the order they started (#536)", async () => {
  const runs = world().sessions;
  // A review finished before the writer failed: read out of order, it would take the line away.
  const review = { review: {} as RunRecord["review"], state: "completed" as const };
  runs.add(run("ws_1", { ...review, intentKey: "a", startedAt: failed.startedAt - 1 }));
  runs.add(run("ws_2", { state: "failed", reason: LOST, intentKey: "b" }));
  const presence = { fetch: (request: Request) => handleRuns(request, runs) } as unknown as PresenceStub;
  expect((await readTaskFailures("acme", presence)).data.get(TASK)?.why).toBe(LOST);
});

test("the card says why, as text, and nothing without a failure (#536)", () => {
  const page = waiverPage(() => Response.json({}));
  const task = { id: TASK, url: "https://github.com/acme/app/issues/7", title: "t", assignees: [] };
  const why = "<b>not markup</b>";
  expect(page.card({ task, column: "todo", failed: why }).textContent).toContain(`The last run failed: ${why}.`);
  expect(page.card({ task, column: "todo" }).textContent).not.toContain("The last run failed");
});

test("the hosted board sends a card its failure line, the same for any viewer (#536)", async () => {
  const presence = {
    fetch: async (request: Request) => {
      const url = new URL(request.url);
      if (!url.pathname.startsWith("/internal/")) return Response.json([]);
      const data = url.search === "?failures" ? { [TASK]: { why: LOST } } : {};
      return Response.json({ cursor: 0, inputs: {}, data });
    },
  };
  const lines = `${JSON.stringify({ tasks: [item(TASK, "1")], readAt: 1, done: true })}\n`;
  const github = (async () => new Response(Bun.file("wboard.example.yml").stream())) as unknown as typeof fetch;
  for (const userId of [42, 43]) {
    const session = { login: `u${userId}`, userId, accessToken: `gh-${userId}`, csrf: "c" };
    const deps = { org: "failures", session, presence, board: { fetch: async () => new Response(lines) } };
    const views: BoardView[] = [];
    await hostedBoard({ ...deps, fetch: github } as Parameters<typeof hostedBoard>[0]).stream!((v) => views.push(v));
    expect(views[0]!.columns.flatMap((c) => c.cards)[0]!.failed).toBe(LOST);
  }
});

const { GIT_FAILED, NO_CHECKOUT } = hostFailures;

test("every sentence a host or the server can send shows as it is (#536)", () => {
  // A sentence added to host-failures.ts is checked here without a change to this test.
  for (const sentence of Object.values(hostFailures)) {
    expect(shownReason(sentence, "desk")).toBe(sentence);
    expect(sentence.length).toBeLessThanOrEqual(REASON_MAX);
  }
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  const api = (status: number | undefined, message: string) =>
    Object.assign(new Anthropic.APIError(status, undefined, message, undefined), { message });
  const limits = ["no", "You have reached your usage limit.", "usage limit; you will regain access on 2027-01-01"];
  const errors = [undefined, ...Array.from({ length: 200 }, (_, i) => 400 + i)].flatMap((status) =>
    limits.map((message) => api(status, message)),
  );
  const said = [...errors.map((error) => ourWords(error, INSIDE)), ourWords(new Error("x"), INSIDE)];
  for (const sentence of [...said, githubWords(new Error("x"))])
    expect(shownReason(sentence.slice(0, 200))).toBe(sentence);
  for (const short of ["the session did not start; try Start again", "the run did not start; try Start again"])
    expect(shownReason(ourWords(new Error("x"), short))).toBe(short);
  quiet.mockRestore();
});
