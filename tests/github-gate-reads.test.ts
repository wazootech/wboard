import { describe, expect, test } from "bun:test";
import { readFacts } from "@/backend/review-policy/facts.ts";
import { readMaterial } from "@/backend/review-policy/material.ts";
import type { ReviewRecord } from "@/backend/review-policy/record.ts";
import type { ReviewSettings } from "@/backend/review-policy/reviewer.ts";
import { liveState } from "@/backend/review-policy/verdict-live.ts";
import type { Fetch } from "@/core/fetch.ts";
import { githubRepoReader } from "@/github/repo-reader.ts";
import { hostedBoard } from "@/hosted/board.ts";
import type { PresenceStub } from "@/worker/route.ts";
import { fakeGitHub, HEAD_SHA } from "./fixtures/fake-github.ts";
import { recordGate } from "./fixtures/gate-record.ts";
import { MOVED, nthPull, STATES } from "./fixtures/gate-scenarios.ts";
import { PR, TASK } from "./fixtures/review-world.ts";
import { verdict } from "./verdict-facts.ts";

// What the gate's reads must keep now that they go through the source-control contract (#365).

const SHA = "[0-9a-f]{40}";
const review: ReviewRecord = { pullRequest: PR, round: 1, writer: "ws_1", head: HEAD_SHA, truncated: false };

/** sent is a record's requests of one tick, or of the review's start. */
const sent = (full: string, tick: "start" | "act" | "retry") => {
  const parts = full.split(/^--- (?:act|retry|late)$/m);
  const part = parts[["start", "act", "retry"].indexOf(tick)]!;
  return part.split("\n").filter((line) => /^(GET|PUT) https:/.test(line));
};

/** noTip answers every branch read with a failure. */
const noTip = (inner: Fetch): Fetch => {
  return (url, init) =>
    url.endsWith("/branches/main") ? Promise.resolve(new Response("no", { status: 502 })) : inner(url, init);
};

describe("the gate's reads", () => {
  test("files are listed by base and head commit, never by pull request number", async () => {
    const { full } = await recordGate(STATES["moved head, same patch"]!);
    const lists = full.split("\n").filter((line) => line.includes("?per_page=1 "));
    expect(lists.length).toBeGreaterThan(1);
    for (const line of lists) expect(line).toMatch(new RegExp(`/compare/${SHA}\\.\\.\\.${SHA}\\?per_page=1 `));
    expect(full).not.toContain("/pulls/9/files");
  });

  test("the file count comes from the same answer as the head", async () => {
    expect((await recordGate({ act: nthPull(1, { changed_files: 2 })() })).end).toContain("did not list every");
    expect((await recordGate({ act: nthPull(2, { changed_files: 2 })() })).end).toStartWith("merge");
  });

  test("a merge is pinned to the head the gate checked", async () => {
    const { full } = await recordGate(STATES["moved head, same patch"]!);
    const merges = full.split("\n").filter((line) => line.startsWith("PUT "));
    expect(merges).toHaveLength(1);
    expect(merges[0]).toEndWith(`{"sha":"${MOVED}","merge_method":"squash"}`);
  });

  test("each read keeps its token", async () => {
    const { full } = await recordGate({});
    const tokens = (lines: string[]) => [...new Set(lines.map((line) => line.split("] ")[1]!.split(" ")[0]))];
    expect(tokens(sent(full, "start"))).toEqual(["read-token"]);
    expect(tokens(sent(full, "act").filter((line) => !line.includes("d".repeat(40))))).toEqual(["merge-token"]);
    expect(tokens(sent(full, "retry"))).toEqual(["read-token"]);
    const anonymous = await recordGate({ settings: {} });
    expect(tokens(sent(anonymous.full, "start"))).toEqual(["anonymous"]);
  });

  test("an unreadable base tip is no tip for a review's material, and stops a verdict's staleness check", async () => {
    const fetch = noTip(fakeGitHub().fetcher);
    const material = await readMaterial(TASK, 9, githubRepoReader({ fetch }));
    expect(material.patchIdentity).toBeString();
    expect(material.syncBase).toBeUndefined();
    const facts = await readFacts(githubRepoReader({ fetch: fakeGitHub().fetcher }), TASK, review);
    const settings = { reader: async () => githubRepoReader({ fetch }) } as unknown as ReviewSettings;
    await expect(liveState(settings, TASK, facts, verdict())).rejects.toThrow("HTTP 502 for /branches/main");
  });

  test("a hosted board reads the factory as the person, and a failed read is never no factory", async () => {
    const asked: string[] = [];
    const fetch = (async (url: string, init?: { headers?: Record<string, string> }) => {
      asked.push(`${new URL(url).pathname} ${init?.headers?.authorization}`);
      return new Response("no", { status: 502 });
    }) as typeof globalThis.fetch;
    const presence = { fetch: async () => Response.json({}) } as unknown as PresenceStub;
    // A token of its own: a failed read is remembered per person and repository for a moment.
    const session = { login: "ada", userId: 42, accessToken: "gh-ada-reads", csrf: "c" };
    const board = hostedBoard({ org: "acme", session, presence, board: presence, fetch, factory: true });
    const found = await board.actions!.roles!(TASK);
    expect(found).toEqual({ roles: [], reason: "Could not read this factory's roles." });
    expect(asked).toEqual(["/repos/acme/app/contents/factory.yaml bearer gh-ada-reads"]);
  });
});
