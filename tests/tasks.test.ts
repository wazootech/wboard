import { expect, test } from "bun:test";
import { eachTask, taskArgs } from "@/cli/tasks.ts";
import { ConfigError } from "@/config/parse.ts";
import { PresenceError } from "@/presence/client.ts";

const stdin = (text: string) => async () => text;

test("task arguments come in order, without repeats, and - reads the task field of each stdin line", async () => {
  expect(await taskArgs(["a/b#1", "a/b#2", "a/b#1"], stdin(""))).toEqual(["a/b#1", "a/b#2"]);
  // `wboard next` puts the id first; `wboard ls` puts it third, after the column and priority.
  const piped = "a/b#3\tFix it\tP1\thttps://x\n" + "todo\tP2\ta/b#4\t\tTitle\t\n\n";
  expect(await taskArgs(["a/b#1", "-"], stdin(piped))).toEqual(["a/b#1", "a/b#3", "a/b#4"]);
  expect(await taskArgs(["-"], stdin("not a task\r\n"))).toEqual(["not a task"]);
  await expect(taskArgs([], stdin(""))).rejects.toThrow(ConfigError);
});

test("one task fails as before; several report each refusal, go on, and exit 1", async () => {
  const warned: string[] = [];
  const done: string[] = [];
  const act = async (task: string) => {
    if (task.endsWith("#2")) throw new PresenceError("already held by eve");
    done.push(task);
  };
  expect(await eachTask(["a/b#1", "a/b#2", "a/b#3"], act, (line) => warned.push(line))).toBe(1);
  expect(done).toEqual(["a/b#1", "a/b#3"]);
  expect(warned).toEqual(["a/b#2: already held by eve"]);
  expect(await eachTask(["a/b#1", "a/b#3"], act)).toBe(0);
  await expect(eachTask(["a/b#2"], act)).rejects.toThrow(PresenceError);
});

test("an error that is not a refusal stops a batch at once, and an empty stdin exits 1", async () => {
  const done: string[] = [];
  const act = async (task: string) => {
    if (task.endsWith("#1")) throw new ConfigError("wboard.yml has no server");
    done.push(task);
  };
  await expect(eachTask(["a/b#1", "a/b#2"], act)).rejects.toThrow(ConfigError);
  expect(done).toEqual([]);
  const warned: string[] = [];
  expect(await eachTask([], act, (line) => warned.push(line))).toBe(1);
  expect(warned).toEqual(["no work items on stdin"]);
});
