import { ConfigError } from "@/config/parse.ts";
import type { Activity } from "@/core/activity.ts";
import { parseTaskId } from "@/core/task.ts";
import { isSessionUrl } from "@/core/sessions.ts";
import { isPayer } from "@/core/spend.ts";
import type { PresenceInput } from "@/presence/types.ts";

/** HoldFields are a claim's fields before they are checked. The holder's login never appears: presence verifies it. */
export interface HoldFields {
  harness: string;
  agent?: string;
  session: string;
  machine?: string;
  /** The live session's claude.ai link. */
  url?: string;
  activity?: string;
  note?: string;
  /** Who the session says pays for it: org or personal. */
  payer?: string;
}

/**
 * holdBody checks a claim's fields and builds the body presence takes. It reads nothing from the process, so the
 * hosted Worker and the CLI share it.
 */
export function holdBody(task: string, fields: HoldFields, defaultActivity: Activity): PresenceInput {
  const id = parseTaskId(task)?.id;
  if (!id) throw new ConfigError(`not a work item ID: ${task} (expected owner/repo#123)`);
  const activity = fields.activity ?? defaultActivity;
  if (activity !== "claimed" && activity !== "coding")
    throw new ConfigError("activity must be claimed or coding (--activity)");
  const url = fields.url || undefined;
  if (url && !isSessionUrl(url)) throw new ConfigError("--url must be a claude.ai/code/session_… link");
  const { harness, agent, session, machine, note } = fields;
  const payer = fields.payer || undefined;
  if (payer !== undefined && !isPayer(payer)) throw new ConfigError("payer must be org or personal");
  return { task: id, harness, agent, session, machine, url, activity, note, payer };
}
