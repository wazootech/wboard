import { parseTaskId } from "@/core/task.ts";
import { isWatchUrl } from "@/core/sessions.ts";
import { isPayer, type Payer } from "@/core/spend.ts";
import { NOTE_MAX, type PresenceInput } from "@/presence/types.ts";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

const optionalName = (value: unknown, field: string): string | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !NAME.test(value)) throw new InputError(`${field} must be a short name`);
  return value;
};

const optionalUrl = (value: unknown): string | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  if (!isWatchUrl(value)) throw new InputError("url must be a claude.ai/code or Claude Console session link");
  return value;
};

const optionalPayer = (value: unknown): Payer | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  if (!isPayer(value)) throw new InputError("payer must be org or personal");
  return value;
};

/** InputError is a request body the presence server refuses. */
export class InputError extends Error {}

/** oneLine trims a note to one line of at most NOTE_MAX characters. */
export function oneLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > NOTE_MAX ? `${line.slice(0, NOTE_MAX - 1)}…` : line;
}

/** parseInput checks a claim body for `task`, which comes from the URL. */
export function parseInput(task: string, body: unknown): PresenceInput {
  const id = parseTaskId(task)?.id;
  if (!id) throw new InputError("task must look like owner/repo#123");
  if (typeof body !== "object" || body === null) throw new InputError("body must be a JSON object");
  const value = body as Record<string, unknown>;
  const session = optionalName(value.session, "session");
  const harness = optionalName(value.harness, "harness");
  if (!session || !harness) throw new InputError("session and harness are required");
  const activity = value.activity ?? "claimed";
  if (activity !== "claimed" && activity !== "coding") throw new InputError("activity must be claimed or coding");
  if (value.note !== undefined && typeof value.note !== "string") throw new InputError("note must be text");
  const note = typeof value.note === "string" ? oneLine(value.note) : undefined;
  return {
    task: id,
    session,
    harness,
    agent: optionalName(value.agent, "agent"),
    machine: optionalName(value.machine, "machine"),
    url: optionalUrl(value.url),
    activity,
    note: note || undefined,
    payer: optionalPayer(value.payer),
  };
}
