import { row } from "@/output/lines.ts";
import type { Change } from "@/presence/changes.ts";

/** changeHolder says who a change is about, as "codex via ethan" or "ethan", or "" when unknown. */
function changeHolder(change: Change): string {
  const record = change.record;
  if (!record) return "";
  return record.agent ? `${record.agent} via ${record.login}` : record.login;
}

/** changeLine prints a change as one tab-separated line: time, event, task, holder, activity, note, machine. */
export function changeLine(change: Change): string {
  const released = change.event === "release";
  const activity = released ? "" : change.record?.activity;
  const note = released ? "" : change.record?.note;
  const time = new Date(change.time).toISOString();
  return row([time, change.event, change.task, changeHolder(change), activity, note, change.record?.machine]);
}

/** changeJson prints a change as one line of JSON, with the time as an ISO string. */
export function changeJson(change: Change): string {
  return `${JSON.stringify({ ...change, time: new Date(change.time).toISOString() })}\n`;
}
