import type { EventDraft } from "@/core/log/types.ts";

export const NOW = 10 * 86_400_000;

export const draft = (over: Partial<EventDraft> = {}, run: string | null = "ws_1"): EventDraft => ({
  kind: "run_started",
  actor: { kind: "system", profile_id: null, agent_profile_id: null },
  subject: {
    work_item: "acme/app#7",
    run_id: run,
    attempt_id: null,
    delegation_id: null,
    message_id: null,
    verdict_id: null,
    checkpoint_id: null,
    target_run_id: null,
    supersedes_seq: null,
  },
  terminal_code: null,
  failure_reason: null,
  activity: null,
  definition_hash: null,
  observed_at: NOW,
  detail: { state: "running" },
  content_hashes: [],
  sensitive: null,
  ...over,
});
