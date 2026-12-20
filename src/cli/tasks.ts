import { text } from "node:stream/consumers";
import { ConfigError } from "@/config/parse.ts";
import { parseTaskId } from "@/core/task.ts";
import { PresenceError } from "@/presence/client.ts";

// A line with no task ID passes through whole, so the command names it in its error.
const taskField = (line: string): string => line.split("\t").find((field) => parseTaskId(field.trim())) ?? line.trim();

/**
 * taskArgs turns a command's arguments into task IDs, in order and without repeats. `-` reads stdin, one task per line,
 * taking each line's first tab-separated field that is a task ID, so `wboard ls` and `wboard next` output pipes in.
 */
export async function taskArgs(
  args: string[],
  readStdin: () => Promise<string> = () => text(process.stdin),
): Promise<string[]> {
  if (args.length === 0) throw new ConfigError("name a task: owner/repo#123, or - to read tasks from stdin");
  const tasks: string[] = [];
  for (const arg of args) {
    if (arg !== "-") tasks.push(arg);
    else for (const line of (await readStdin()).split(/\r?\n/)) tasks.push(taskField(line));
  }
  return [...new Set(tasks.filter((task) => task !== ""))];
}

/**
 * eachTask runs `act` on every task in turn and returns the exit code. A presence refusal, such as a task someone else
 * holds, is reported and the rest still run, ending in exit 1; any other error stops at once, as for a single task.
 */
export async function eachTask(
  tasks: string[],
  act: (task: string) => Promise<void>,
  warn: (line: string) => void = (line) => void process.stderr.write(`wboard: ${line}\n`),
): Promise<number> {
  if (tasks.length === 0) {
    warn("no tasks on stdin");
    return 1;
  }
  if (tasks.length === 1) return act(tasks[0]!).then(() => 0);
  let failed = false;
  for (const task of tasks) {
    try {
      await act(task);
    } catch (error) {
      if (!(error instanceof PresenceError)) throw error;
      warn(`${task}: ${error.message}`);
      failed = true;
    }
  }
  return failed ? 1 : 0;
}
