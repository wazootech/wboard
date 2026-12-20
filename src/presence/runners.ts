import { parseTaskId } from "@/core/task.ts";

/** RunnerInfo is a connected host, as clients see it. `runner` here and in `/v1/runner` is the old wire name of the host (#190). */
export interface RunnerInfo {
  id: string;
  login: string;
  machine: string;
  harnesses: string[];
  /** runs lists the harnesses this host can run headless, for review-loop runs (#256); absent means none. */
  runs?: string[];
  /** roles is true when this host delivers a factory role's instructions (#382); absent means it would drop them. */
  roles?: true;
}

/** StartMessage is what the server sends a host to start a session. The host builds the prompt itself. */
export interface StartMessage {
  type: "start";
  task: string;
  harness: string;
  /** The login that pressed Start; always the host's own login. */
  by: string;
}

/** StartResult says whether a start reached a host. */
export type StartResult = { ok: true } | { ok: false; status: 400 | 403 | 404; error: string };

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;

/** RunnerRegistry tracks connected hosts and forwards starts to them. */
export class RunnerRegistry {
  private readonly runners = new Map<string, RunnerInfo & { send: (text: string) => void }>();
  private next = 1;

  /** `newId` names a new host. A server that restarts while hosts stay connected passes one that never repeats. */
  constructor(private readonly newId?: () => string) {}

  /**
   * add registers a host from its hello message and returns its id, or undefined if the hello is malformed. A server
   * restoring a host it already registered passes the host's `id`.
   */
  add(login: string, hello: unknown, send: (text: string) => void, id?: string): string | undefined {
    const { machine, harnesses, runs, roles } = (hello ?? {}) as {
      machine?: unknown;
      harnesses?: unknown;
      runs?: unknown;
      roles?: unknown;
    };
    if (typeof machine !== "string" || !NAME.test(machine)) return undefined;
    if (!Array.isArray(harnesses) || !harnesses.every((name) => typeof name === "string" && NAME.test(name))) {
      return undefined;
    }
    const key = id ?? this.newId?.() ?? `r${this.next++}`;
    const headless = Array.isArray(runs) ? runs.filter((name) => typeof name === "string" && NAME.test(name)) : [];
    const extra = {
      ...(headless.length > 0 && { runs: headless.slice(0, 20) }),
      ...(roles === true && { roles: true as const }),
    };
    this.runners.set(key, { id: key, login, machine, harnesses: harnesses.slice(0, 20), ...extra, send });
    return key;
  }

  /** remove forgets a host when its connection closes. */
  remove(id: string): void {
    this.runners.delete(id);
  }

  /** list returns the hosts owned by `login`. Nobody sees another person's machines. */
  list(login: string): RunnerInfo[] {
    return [...this.runners.values()]
      .filter((runner) => runner.login === login)
      .map(({ send: _send, ...info }) => info);
  }

  /** start asks one of `login`'s own hosts to start `harness` on `task`. */
  start(login: string, request: unknown): StartResult {
    const { runner: id, task, harness } = (request ?? {}) as Record<string, unknown>;
    const parsed = typeof task === "string" ? parseTaskId(task) : undefined;
    if (!parsed || typeof id !== "string" || typeof harness !== "string") {
      return { ok: false, status: 400, error: "send runner, task (owner/repo#123), and harness" };
    }
    const runner = this.runners.get(id);
    if (!runner) return { ok: false, status: 404, error: "no such host; it may have disconnected" };
    if (runner.login !== login)
      return { ok: false, status: 403, error: "you can only start sessions on your own hosts" };
    if (!runner.harnesses.includes(harness)) return { ok: false, status: 400, error: `that host has no ${harness}` };
    const message: StartMessage = { type: "start", task: parsed.id, harness, by: login };
    runner.send(JSON.stringify(message));
    return { ok: true };
  }
}
