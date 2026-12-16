import type {
  BackendAdapter,
  Capabilities,
  GitHubAccess,
  NativeStatus,
  StartedSession,
  StartSpec,
  Usage,
} from "@/backend/contract.ts";

/** FakeSession is what the fake backend keeps for one session, so tests can look inside. */
export interface FakeSession {
  spec: StartSpec;
  status: NativeStatus;
  inbox: string[];
  github?: GitHubAccess;
  usage: Usage;
}

/**
 * Fault is one way the fake can break its contract, so a test can show the matching conformance check catches it.
 * `drop-message` accepts a pushed message and loses it. `interrupt-ends` ends the session on interrupt. `stop-ignored`
 * leaves a stopped session running. `send-after-end` and `send-unknown` accept messages that have nowhere to go.
 * `bad-usage` reports fractional or negative counts. `usage-regresses` reports less usage each time. `done-hidden`
 * and `failure-hidden` end a session without saying it finished or failed.
 */
export type Fault =
  | "drop-message"
  | "interrupt-ends"
  | "stop-ignored"
  | "send-after-end"
  | "send-unknown"
  | "bad-usage"
  | "usage-regresses"
  | "done-hidden"
  | "failure-hidden";

const FULL: Capabilities = {
  canPushMessage: true,
  canPollInbox: false,
  canInterrupt: true,
  canResume: true,
  reportsUsage: true,
  reportsCost: false,
  deliveryLatencyMs: 0,
};

const noUsage = (): Usage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  activeSeconds: 0,
});

/** FakeAdapter is an in-memory backend for conformance tests. It honours idempotency keys as a real one must. */
export class FakeAdapter implements BackendAdapter {
  readonly id = "fake";
  readonly sessions = new Map<string, FakeSession>();
  private readonly byKey = new Map<string, string>();
  private usageReads = 0;

  constructor(
    readonly capabilities: Capabilities = FULL,
    private readonly faults: readonly Fault[] = [],
  ) {}

  private session(nativeId: string): FakeSession {
    const session = this.sessions.get(nativeId);
    if (!session) throw new Error(`no session ${nativeId}`);
    return session;
  }

  start(spec: StartSpec): Promise<StartedSession> {
    const existing = this.byKey.get(spec.idempotencyKey);
    const nativeId = existing ?? `fake_${this.sessions.size + 1}`;
    if (!existing) {
      this.byKey.set(spec.idempotencyKey, nativeId);
      const status: NativeStatus = { state: "running" };
      this.sessions.set(nativeId, { spec, status, inbox: [], github: spec.github, usage: noUsage() });
    }
    const { status } = this.session(nativeId);
    return Promise.resolve({ nativeId, status, meta: { fake: { key: spec.idempotencyKey } } });
  }

  status(nativeId: string): Promise<NativeStatus> {
    return Promise.resolve(this.session(nativeId).status);
  }

  send(nativeId: string, text: string): Promise<void> {
    if (!this.sessions.has(nativeId) && this.faults.includes("send-unknown")) return Promise.resolve();
    const session = this.sessions.get(nativeId);
    if (!session) return Promise.reject(new Error(`no session ${nativeId}`));
    if (session.status.state === "ended" && !this.faults.includes("send-after-end"))
      return Promise.reject(new Error("session ended"));
    if (!this.faults.includes("drop-message")) session.inbox.push(text);
    return Promise.resolve();
  }

  interrupt(nativeId: string): Promise<void> {
    const ends = this.faults.includes("interrupt-ends");
    this.session(nativeId).status = ends
      ? { state: "ended", reason: "interrupted" }
      : { state: "idle", reason: "interrupted" };
    return Promise.resolve();
  }

  stop(nativeId: string): Promise<void> {
    const session = this.session(nativeId);
    if (!this.faults.includes("stop-ignored")) session.status = { state: "ended", reason: "stopped" };
    return Promise.resolve();
  }

  usage(nativeId: string): Promise<Usage> {
    const { usage } = this.session(nativeId);
    this.usageReads += 1;
    if (this.faults.includes("bad-usage")) return Promise.resolve({ ...usage, inputTokens: -1.5 });
    if (this.faults.includes("usage-regresses"))
      return Promise.resolve({ ...usage, activeSeconds: 100 - this.usageReads });
    return Promise.resolve(usage);
  }

  rotateGitHub(nativeId: string, access: GitHubAccess): Promise<void> {
    this.session(nativeId).github = access;
    return Promise.resolve();
  }

  /** received is what the backend delivered into a session, for conformance to read. */
  received(nativeId: string): string[] {
    return this.session(nativeId).inbox;
  }

  /** finish makes the session end its turn with a done report, as a session does after it opens its pull request. */
  finish(nativeId: string, pull: string): void {
    const done = this.faults.includes("done-hidden");
    this.session(nativeId).status = done
      ? { state: "idle", reason: "end_turn" }
      : { state: "idle", reason: "end_turn", report: { kind: "done", detail: pull } };
  }

  /** fail makes the backend report an error that ended the session. */
  fail(nativeId: string): void {
    const hidden = this.faults.includes("failure-hidden");
    this.session(nativeId).status = hidden ? { state: "ended" } : { state: "ended", reason: "error", failed: true };
  }
}
