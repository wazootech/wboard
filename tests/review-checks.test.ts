import { describe, expect, test } from "bun:test";
import {
  ACTIONS_APP_ID,
  type CheckInput,
  type CheckRunJson,
  checkState,
} from "@/backend/review-policy/ci.ts";
import { ChecksUnreadable } from "@/core/scm/check-state.ts";
import { readRequired, type RequiredCheck } from "@/backend/review-policy/required-checks.ts";
import { fakeGitHub } from "./fixtures/fake-github.ts";

const APP = 4242;
const run = (status: string, conclusion: string | null = null, name = "ci", app = ACTIONS_APP_ID): CheckRunJson => ({
  name,
  app: { id: app },
  status,
  conclusion,
});
const suite = (status: string, app: number, runs: number, conclusion = status === "completed" ? "success" : null) => ({
  status,
  conclusion,
  app: { id: app },
  latest_check_runs_count: runs,
});

/** state reads checks from short lists: runs, then optional statuses, suites and required checks. */
function state(
  runs: CheckRunJson[],
  more: { statuses?: { context: string; state: string }[]; suites?: object[]; required?: RequiredCheck[] } = {},
) {
  const statuses = more.statuses ?? [];
  const suites = more.suites ?? [];
  const input: CheckInput = {
    runs: { total_count: runs.length, check_runs: runs },
    status: { state: "pending", total_count: statuses.length, statuses },
    suites: { total_count: suites.length, check_suites: suites },
    required: more.required ?? [],
  };
  return checkState(input);
}

describe("checkState", () => {
  test("is green only when every check run and status passed", () => {
    expect(state([run("completed", "success"), run("completed", "skipped", "lint")])).toBe("green");
    expect(state([], { statuses: [{ context: "ci", state: "success" }] })).toBe("green");
    expect(state([run("completed", "neutral")], { statuses: [{ context: "x", state: "success" }] })).toBe("green");
  });

  test("is pending while a run or status is still going", () => {
    expect(state([run("in_progress")])).toBe("pending");
    expect(state([run("completed", "success")], { statuses: [{ context: "ci", state: "pending" }] })).toBe("pending");
  });

  test("is red on any failure, and on a list it cannot read in full", () => {
    expect(state([run("completed", "failure"), run("in_progress", null, "b")])).toBe("red");
    expect(state([run("completed", "cancelled"), run("completed", "timed_out", "b")])).toBe("red");
    expect(state([], { statuses: [{ context: "ci", state: "error" }] })).toBe("red");
  });

  test("a list cut short or of the wrong shape is unknown and throws, never green or red", () => {
    const ok = { runs: { total_count: 0, check_runs: [] }, status: { total_count: 0, statuses: [] }, required: [] };
    const suites = { total_count: 0, check_suites: [] };
    expect(checkState({ ...ok, suites })).toBe("unavailable");
    const cut = { total_count: 101, check_runs: [run("completed", "success")] };
    expect(() => checkState({ ...ok, runs: cut, suites })).toThrow("could not read every check");
    expect(() => checkState({ ...ok, runs: {}, suites })).toThrow(ChecksUnreadable);
    expect(() => checkState({ ...ok, status: { total_count: 2, statuses: [] }, suites })).toThrow(ChecksUnreadable);
    expect(() => checkState({ ...ok, status: { state: "pending", total_count: 0 }, suites })).toThrow(ChecksUnreadable);
    expect(() => checkState({ ...ok, suites: {} })).toThrow(ChecksUnreadable);
  });

  test("a required check not created yet is pending, not green (#170)", () => {
    const required = [{ context: "e2e" }];
    expect(state([run("completed", "success")])).toBe("green");
    expect(state([run("completed", "success")], { required })).toBe("pending");
    expect(state([], { required })).toBe("pending");
  });

  test("a required check present and passed is green, from a run or a status", () => {
    const required = [{ context: "e2e" }];
    expect(state([run("completed", "success"), run("completed", "success", "e2e")], { required })).toBe("green");
    expect(state([], { required, statuses: [{ context: "e2e", state: "success" }] })).toBe("green");
  });

  test("a required check bound to an App counts only from that App", () => {
    const required = [{ context: "e2e", integrationId: APP }];
    expect(state([run("completed", "success", "e2e", 99)], { required })).toBe("pending");
    expect(state([], { required, statuses: [{ context: "e2e", state: "success" }] })).toBe("pending");
    expect(state([run("completed", "success", "e2e", APP)], { required })).toBe("green");
  });

  test("a suite still queued or running is pending; an idle App's empty queued suite is not", () => {
    const done = [run("completed", "success")];
    expect(state(done, { suites: [suite("queued", ACTIONS_APP_ID, 0)] })).toBe("pending");
    expect(state(done, { suites: [suite("in_progress", 7, 0)] })).toBe("pending");
    expect(state(done, { suites: [suite("queued", 7, 1)] })).toBe("pending");
    expect(state(done, { suites: [suite("queued", 7, 0), suite("completed", ACTIONS_APP_ID, 1)] })).toBe("green");
    const required = [
      { context: "ci", integrationId: ACTIONS_APP_ID },
      { context: "late", integrationId: APP },
    ];
    expect(state([...done, run("completed", "success", "late", APP)], { required })).toBe("green");
    expect(state(done, { required: [{ context: "ci" }], suites: [suite("queued", APP, 0)] })).toBe("green");
    expect(state(done, { required, suites: [suite("queued", APP, 0)] })).toBe("pending");
    const lateDone = [...done, run("completed", "success", "late", APP)];
    expect(state(lateDone, { required, suites: [suite("queued", APP, 2)] })).toBe("pending");
  });

  test("a completed suite's conclusion counts even with no runs", () => {
    const done = [run("completed", "success")];
    expect(state(done, { suites: [suite("completed", ACTIONS_APP_ID, 0, "cancelled")] })).toBe("unavailable");
    expect(state(done, { suites: [suite("completed", ACTIONS_APP_ID, 0, "stale")] })).toBe("unavailable");
    expect(state(done, { suites: [suite("completed", ACTIONS_APP_ID, 0, "startup_failure")] })).toBe("red");
    expect(state(done, { suites: [suite("completed", 7, 0, "action_required")] })).toBe("red");
    expect(state(done, { suites: [suite("completed", 7, 0, "neutral"), suite("queued", 7, 0)] })).toBe("green");
  });

  test("cancelled checks are unavailable, neither green nor red, unless another check is red or running", () => {
    expect(state([run("completed", "cancelled")])).toBe("unavailable");
    expect(state([run("completed", "success"), run("completed", "stale", "b")])).toBe("unavailable");
    expect(state([run("completed", "cancelled"), run("queued", null, "b")])).toBe("pending");
  });

  test("no checks at all are unavailable", () => {
    expect(state([])).toBe("unavailable");
    expect(state([], { suites: [suite("queued", 7, 0)] })).toBe("unavailable");
  });
});

describe("readRequired", () => {
  const ref = { owner: "acme", repo: "app", number: 7 };
  const rule = (checks: object[]) => ({
    type: "required_status_checks",
    parameters: { required_status_checks: checks },
  });
  const read = (options: Parameters<typeof fakeGitHub>[0]) => ({ fetch: fakeGitHub(options).fetcher });

  test("reads rulesets and legacy protection together, with each check's App, without duplicates", async () => {
    const rules = [
      { type: "pull_request", parameters: {} },
      rule([{ context: "ci" }, { context: "e2e", integration_id: APP }]),
    ];
    const protection = {
      enabled: true,
      required_status_checks: {
        enforcement_level: "everyone",
        contexts: ["ci", "legacy"],
        checks: [
          { context: "ci", app_id: null },
          { context: "deploy", app_id: 7 },
        ],
      },
    };
    const checks = await readRequired(read({ rules, branch: { protected: true, protection } }), ref, "main");
    expect(checks).toEqual([
      { context: "ci" },
      { context: "e2e", integrationId: APP },
      { context: "deploy", integrationId: 7 },
      { context: "legacy" },
    ]);
  });

  test("an unprotected branch, or protection with checks off, requires nothing", async () => {
    expect(await readRequired(read({ rules: [] }), ref, "main")).toEqual([]);
    // wazootech/wboard's main as GitHub answered it on 2026-12-17: a ruleset, legacy protection off.
    const protection = {
      enabled: false,
      required_status_checks: { enforcement_level: "off", contexts: [], checks: [] },
    };
    const rules = [{ type: "pull_request", parameters: { required_approving_review_count: 1 } }];
    expect(await readRequired(read({ rules, branch: { protected: true, protection } }), ref, "main")).toEqual([]);
  });

  test("reads every page of rules", async () => {
    const filler = Array.from({ length: 100 }, () => ({ type: "pull_request", parameters: {} }));
    expect(await readRequired(read({ rules: [...filler, rule([{ context: "late" }])] }), ref, "main")).toEqual([
      { context: "late" },
    ]);
  });

  test("rulesets refused for the plan read as none; any other 403 throws", async () => {
    const body = JSON.stringify({
      message: "Upgrade to GitHub Pro or make this repository public to enable this feature.",
    });
    expect(await readRequired(read({ rulesStatus: 403, rulesBody: body }), ref, "main")).toEqual([]);
    await expect(readRequired(read({ rulesStatus: 403 }), ref, "main")).rejects.toThrow("HTTP 403");
  });

  test("refused, malformed or unexplained rules are unknown and throw, never none", async () => {
    await expect(readRequired(read({ rulesStatus: 404 }), ref, "main")).rejects.toThrow("HTTP 404");
    await expect(readRequired(read({ rules: [rule([{ name: "ci" }])] }), ref, "main")).rejects.toThrow("malformed");
    await expect(readRequired(read({ rules: [rule("ci" as unknown as object[])] }), ref, "main")).rejects.toThrow();
    await expect(readRequired(read({ branch: { protected: true } }), ref, "main")).rejects.toThrow("protected");
    await expect(readRequired(read({ branch: { protected: undefined } }), ref, "main")).rejects.toThrow();
  });
});
