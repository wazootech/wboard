import { spyOn } from "bun:test";
import type { NativeStatus } from "@/backend/contract.ts";
import type { Verdict } from "@/backend/review-policy/verdict.ts";
import { sha256Hex } from "@/core/log/hash.ts";
import type { Fetch } from "@/core/fetch.ts";
import { syncOrg } from "@/worker/cloud-sync.ts";
import { sealRun } from "@/worker/seal-run.ts";
import { type FakeGitHubOptions, fakeGitHub, HEAD_SHA } from "./fake-github.ts";
import { CREDENTIALS, identityOf, MERGING } from "./review-acting.ts";
import type { TestSettings } from "./review-settings.ts";
import { PR, TASK, world } from "./review-world.ts";
import { scope, seal } from "./seal-fixtures.ts";
import { waiverWorld } from "./waiver-world.ts";

/** Fault answers a request in place of the fake GitHub, throws as a failed fetch does, or returns undefined. */
export type Fault = (url: URL, accept: string, method: string) => Response | undefined;

/** Scenario is one row of the table: GitHub at the review's start and when wboard acts, and what fails then. */
export interface Scenario {
  before?: FakeGitHubOptions;
  after?: FakeGitHubOptions;
  start?: Fault;
  act?: Fault;
  verdict?: Verdict;
  settings?: TestSettings;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const stable = (text: string) => text.replace(UUID, "ID").replace(/vrd_[0-9a-f]{64}/g, "vrd_HASH");

/** recorder wraps a fetch so that every request is one line: method, URL, accept header and token. */
export function recorder(inner: Fetch, lines: string[], fault: () => Fault | undefined): Fetch {
  return async (url, init) => {
    const headers = new Headers(init.headers);
    const method = init.method ?? "GET";
    const accept = headers.get("accept") ?? "";
    const token = headers.get("authorization")?.replace(/^bearer /, "") ?? "anonymous";
    const body = typeof init.body === "string" ? ` ${init.body}` : "";
    lines.push(`${method} ${url} [${accept}] ${token}${body}`);
    return fault()?.(new URL(url), accept, method) ?? inner(url, init);
  };
}

/** logged collects what console.warn and console.error print while `run` runs. */
export async function logged(lines: string[], run: () => Promise<void>): Promise<void> {
  const text = (value: unknown) => (value instanceof Error ? `${value.name}: ${value.message}` : String(value));
  const spies = (["warn", "error"] as const).map((level) =>
    spyOn(console, level).mockImplementation((...args) => void lines.push(`${level} ${args.map(text).join(" ")}`)),
  );
  try {
    await run();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

/** recordGate runs one scenario through the writer's seal, the review's start, the gate and the deploy check. */
export async function recordGate(scenario: Scenario): Promise<{ end: string; full: string }> {
  const lines: string[] = [];
  const github = fakeGitHub({ ...scenario.before });
  let fault = scenario.start;
  const fetch = recorder(github.fetcher, lines, () => fault);
  const settings = scenario.settings ?? { policy: MERGING, ...CREDENTIALS, token: "read-token" };
  const w = world({}, { fetch, ...settings });
  const sealed = identityOf(scenario.before);
  const own = [seal({ runId: w.writer.id, scopes: [scope({ endRef: HEAD_SHA, patchIdentity: sealed })] })];
  w.deps.internal.sealsFor = async () => own;
  let waited = false;
  await logged(lines, async () => {
    w.finish();
    await syncOrg(w.deps);
    const reviewer = w.adapter.sessions.get("fake_2");
    if (reviewer) {
      const findings = { blocking: 0, minor: 0, nit: 0, items: [] };
      const review = { verdict: scenario.verdict ?? "merge", summary: "s", findings };
      reviewer.usage.cents = 50;
      reviewer.status = { state: "idle", reason: "end_turn", review } as NativeStatus;
    }
    Object.assign(github.options, scenario.after);
    fault = scenario.act;
    for (const [name, wait] of [
      ["act", 1_000],
      ["retry", 60_000],
      ["late", 40 * 60_000],
    ] as const) {
      lines.push(`--- ${name}`);
      w.now.at += wait;
      await syncOrg(w.deps);
      for (const r of w.reviewers()) lines.push(JSON.stringify({ state: r.state, move: r.reason, review: r.review }));
      lines.push(JSON.stringify(w.verdicts.forWorkItem(TASK)));
      if (name === "act") waited = !w.reviewers()[0]?.review?.action;
      lines.push(
        JSON.stringify(
          w.store
            .forTask(TASK)
            .filter((run) => run.fixes)
            .map((run) => run.fixes),
        ),
      );
    }
  });
  const reviewer = w.reviewers()[0];
  const action = reviewer?.review?.action;
  const end = action
    ? `${action.outcome}${action.deploy ? ` deploy=${action.deploy}` : ""}: ${action.reason}`
    : `no action, reviewer ${reviewer?.state ?? "not started"}${reviewer?.reason ? `: ${reviewer.reason}` : ""}`;
  const full = stable(lines.join("\n"));
  return { end: stable(`${waited ? "waits, then " : ""}${end}`), full };
}

/** recordSeal captures the seal of a run that pushed to the pull request, and records what it read and stored. */
export async function recordSeal(options: FakeGitHubOptions, fault?: Fault, settings: TestSettings = {}) {
  const lines: string[] = [];
  const github = fakeGitHub(options);
  const answers: Fetch = async (url, init) => {
    const path = new URL(url).pathname;
    if (path === "/repos/acme/app") return Response.json({ default_branch: "main" });
    if (path.includes("/git/ref/heads/")) return Response.json({ object: { sha: HEAD_SHA } });
    if (/\/compare\/[^.]+\.\.\.[0-9a-z]+$/.test(path) && url.includes("per_page"))
      return Response.json({ merge_base_commit: { sha: "b".repeat(40) }, files: github.options.files ?? [] });
    return github.fetcher(url, init);
  };
  const w = world({}, { fetch: recorder(answers, lines, () => fault), token: "read-token", ...settings });
  w.deps.internal.sealsFor = async () => [];
  w.deps.internal.seal = async (stored) => (lines.push(JSON.stringify(stored.scopes)), stored);
  await logged(lines, async () => {
    const run = { ...w.writer, state: "completed" as const, endedAt: w.now.at, done: PR };
    lines.push(String(await sealRun(w.deps, run).catch((error: Error) => `threw ${error.message}`)));
  });
  return { end: lines.at(-1)!, full: stable(lines.join("\n")) };
}

/** recordWaiver previews a waiver, which reads the pull request as the signed-in person, and records it. */
export async function recordWaiver(pullFault?: (url: URL, accept: string) => Response | undefined) {
  const lines: string[] = [];
  const w = await waiverWorld();
  const fault: Fault | undefined = pullFault && ((url, accept) => pullFault(url, accept));
  w.deps.fetch = recorder(w.githubFetch as Fetch, lines, () => fault) as typeof w.githubFetch;
  let end = "";
  await logged(lines, async () => {
    const got = await w.send("settlement-waiver");
    end = `${got.status}: ${got.body.error ?? got.body.patchIdentity}`;
    lines.push(end);
  });
  return { end, full: stable(lines.join("\n")) };
}

/** digest is a short name for a full record, so any change to a request or a stored value shows. */
export const digest = (full: string) => sha256Hex(new TextEncoder().encode(full)).slice(0, 12);
