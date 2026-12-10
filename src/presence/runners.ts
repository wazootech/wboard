import { parseTaskId } from "@/core/task.ts";

/** RunnerInfo is a connected runner, as clients see it. */
export interface RunnerInfo {
  id: string;
  login: string;
  machine: string;
  harnesses: string[];
}

/** StartMessage is what the server sends a runner to start a session. The runner builds the prompt itself. */
export interface StartMessage {
  type: "start";
  task: string;
  harness: string;
  /** The login that pressed Start; always the runner's own login. */
  by: string;
}

/** StartResult says whether a start reached a runner. */
export type StartResult = { ok: true } | { ok: false; status: 400 | 403 | 404; error: string };

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;

/** RunnerRegistry tracks connected runners and forwards starts to them. */
export class RunnerRegistry {
  private readonly runners = new Map<string, RunnerInfo & { send: (text: string) => void }>();
  private next = 1;

  /** `newId` names a new runner. A host that restarts while runners stay connected passes one that never repeats. */
  constructor(private readonly newId?: () => string) {}

  /**
   * add registers a runner from its hello message and returns its id, or undefined if the hello is malformed. A host
   * restoring a runner it already registered passes the runner's `id`.
   */
  add(login: string, hello: unknown, send: (text: string) => void, id?: string): string | undefined {
    const { machine, harnesses } = (hello ?? {}) as { machine?: unknown; harnesses?: unknown };
    if (typeof machine !== "string" || !NAME.test(machine)) return undefined;
    if (!Array.isArray(harnesses) || !harnesses.every((name) => typeof name === "string" && NAME.test(name))) {
      return undefined;
    }
    const key = id ?? this.newId?.() ?? `r${this.next++}`;
    this.runners.set(key, { id: key, login, machine, harnesses: harnesses.slice(0, 20), send });
    return key;
  }

  /** remove forgets a runner when its connection closes. */
  remove(id: string): void {
    this.runners.delete(id);
  }

  /** list returns the runners owned by `login`. Nobody sees another person's machines. */
  list(login: string): RunnerInfo[] {
    return [...this.runners.values()]
      .filter((runner) => runner.login === login)
      .map(({ id, login: owner, machine, harnesses }) => ({ id, login: owner, machine, harnesses }));
  }

  /** start asks one of `login`'s own runners to start `harness` on `task`. */
  start(login: string, request: unknown): StartResult {
    const { runner: id, task, harness } = (request ?? {}) as Record<string, unknown>;
    const parsed = typeof task === "string" ? parseTaskId(task) : undefined;
    if (!parsed || typeof id !== "string" || typeof harness !== "string") {
      return { ok: false, status: 400, error: "send runner, task (owner/repo#123), and harness" };
    }
    const runner = this.runners.get(id);
    if (!runner) return { ok: false, status: 404, error: "no such runner; it may have disconnected" };
    if (runner.login !== login)
      return { ok: false, status: 403, error: "you can only start sessions on your own runners" };
    if (!runner.harnesses.includes(harness)) return { ok: false, status: 400, error: `that runner has no ${harness}` };
    const message: StartMessage = { type: "start", task: parsed.id, harness, by: login };
    runner.send(JSON.stringify(message));
    return { ok: true };
  }
}
