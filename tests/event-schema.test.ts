import { expect, test } from "bun:test";
import type { EventDraft } from "@/core/log/types.ts";
import { EventLog } from "@/worker/event-log.ts";
import { draft, NOW } from "./fixtures/event-draft.ts";
import { memorySql } from "./fixtures/memory-sql.ts";

const PROFILE = "prof_" + "0123abcd-0123-4567-89ab-0123456789ab";
const long = "x".repeat(5000);
const sub = (over: object) => ({ ...draft().subject, ...over });
const sent = (detail: object): Partial<EventDraft> => ({
  kind: "message_sent",
  detail: detail as EventDraft["detail"],
});
const bad = (over: object) => over as Partial<EventDraft>;

test("a draft with a body, prompt, long string, or key off its kind's list is refused and writes nothing", () => {
  const log = new EventLog(
    memorySql(),
    () => "acme",
    () => NOW,
  );
  const refused = [
    { detail: { body: "hello" } },
    { detail: { prompt: "do it" } },
    { detail: { reason: "free text" } },
    { detail: { state: "x".repeat(201) } },
    { detail: { state: 1.5 } },
    { detail: { state: "running", login: "ada" } },
    { kind: "run_activity_changed", detail: { cents: 5 } },
    { kind: "export_recorded", detail: { state: "running" } },
    { actor: { kind: "human", profile_id: "ada", agent_profile_id: null } },
    { sensitive: { why: "x".repeat(201) } },
    { sensitive: { body: "hello" } },
    { token: "ghp_x" },
    { kind: "heartbeat" },
  ];
  for (const over of refused) expect(() => log.append(draft(bad(over)))).toThrow();
  expect(log.range(0, 10)).toEqual([]);
  expect(() => log.append(draft({ detail: { state: "x".repeat(200) } }))).not.toThrow();
});

test("a nested or non-scalar detail value is refused", () => {
  const log = new EventLog(
    memorySql(),
    () => "acme",
    () => NOW,
  );
  for (const state of [{ body: long }, [long], undefined, () => 1])
    expect(() => log.append(draft(bad({ detail: { state } })))).toThrow();
});

test("a body or free text in any other envelope field is refused", () => {
  const log = new EventLog(
    memorySql(),
    () => "acme",
    () => NOW,
  );
  const hash = { field: "message_body", alg: "hmac-sha256", hex: "a".repeat(64) };
  const refused = [
    { activity: long },
    { definition_hash: long },
    { subject: sub({ work_item: long }) },
    { subject: sub({ message_id: long }) },
    { subject: sub({ supersedes_seq: "1" }) },
    { observed_at: long },
    { terminal_code: long },
    { failure_reason: "the backend said: " + long },
    { actor: { kind: long, profile_id: null, agent_profile_id: null } },
    { content_hashes: [long] },
    { content_hashes: [{ ...hash, hex: long }] },
    { content_hashes: [{ ...hash, body: long }] },
    { content_hashes: [{ ...hash, field: "other" }] },
    { sensitive: { why: [long] } },
    { sensitive: { result: long } },
    { sensitive: { decision: long } },
    { sensitive: { labels: { body: long } } },
    { sensitive: { labels: [long] } },
    { sensitive: { labels: { [long]: "x" } } },
    { sensitive: { labels: { token: "x" } } },
    { sensitive: { labels: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`l${i}`, "x"])) } },
    { content_hashes: Array.from({ length: 9 }, () => hash) },
    sent({ from: "ws_" + "a".repeat(198), to: PROFILE }),
    sent({ from: PROFILE, to: "ws_" + "a".repeat(100000) }),
    sent({ from: "ada", to: PROFILE }),
    sent({ from: PROFILE, to: "12345" }),
    { kind: "budget_reserved", detail: { cents: 5, payer: "octocat" } },
  ];
  for (const over of refused) expect(() => log.append(draft(bad(over)))).toThrow();
  expect(log.range(0, 10)).toEqual([]);
  const allowed = [
    { content_hashes: [hash], sensitive: { why: "ok", labels: { a: "b" }, result: "r" } },
    {
      actor: { kind: "human", profile_id: PROFILE, agent_profile_id: null },
      terminal_code: "failed",
      failure_reason: "timeout",
    },
    sent({ from: PROFILE, to: "ws_1" }),
    { kind: "budget_reserved", detail: { cents: 5, payer: "org" } },
  ];
  for (const over of allowed) expect(() => log.append(draft(bad(over)))).not.toThrow();
});
