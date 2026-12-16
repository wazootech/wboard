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
  /** findings is what a reviewer's last message holds above its ITERATE verdict. */
  findings?: string;
}

/**
 * Fault is one way the fake can break its contract, so a test can show the matching conformance check catches it.
 * `drop-message` accepts a pushed message and loses it. `interrupt-ends` ends the session on interrupt. `stop-ignored`
 * leaves a stopped session running. `send-after-end` and `send-unknown` accept messages that have nowhere to go.
 * `bad-usage` reports fractional or negative counts. `usage-regresses:<count>` reports less of that count each time it
 * is read. `cost-missing` leaves out a cost the adapter claims to report. `send-to-all`, `interrupt-all`, `stop-all`
 * and `usage-of-first` act on every session, or read the first one's, instead of the one asked about.
 * `stop-failed` makes a stopped session read as failed, and `unknown-running` makes a session that is not there read
 * as running. `done-hidden` and `failure-hidden` end a session without saying it finished or failed.
 */
export type Fault =
  | "drop-message"
  | "interrupt-ends"
  | "stop-ignored"
  | "send-after-end"
  | "send-unknown"
  | "bad-usage"
  | `usage-regresses:${keyof Usage}`
  | "cost-missing"
  | "send-to-all"
  | "interrupt-all"
  | "stop-all"
  | "usage-of-first"
  | "stop-failed"
  | "unknown-running"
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
  private readonly all = () => [...this.sessions.values()];
  private has = (fault: Fault) => this.faults.includes(fault);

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
    if (!this.sessions.has(nativeId) && this.has("unknown-running")) return Promise.resolve({ state: "running" });
    const session = this.sessions.get(nativeId);
    return session ? Promise.resolve(session.status) : Promise.reject(new Error(`no session ${nativeId}`));
  }

  send(nativeId: string, text: string): Promise<void> {
    if (!this.sessions.has(nativeId) && this.has("send-unknown")) return Promise.resolve();
    const session = this.sessions.get(nativeId);
    if (!session) return Promise.reject(new Error(`no session ${nativeId}`));
    if (session.status.state === "ended" && !this.has("send-after-end"))
      return Promise.reject(new Error("session ended"));
    if (this.has("send-to-all")) for (const each of this.all()) each.inbox.push(text);
    else if (!this.has("drop-message")) session.inbox.push(text);
    return Promise.resolve();
  }

  interrupt(nativeId: string): Promise<void> {
    const ends = this.has("interrupt-ends");
    const targets = this.has("interrupt-all") ? this.all() : [this.session(nativeId)];
    for (const target of targets)
      target.status = ends ? { state: "ended", reason: "interrupted" } : { state: "idle", reason: "interrupted" };
    return Promise.resolve();
  }

  stop(nativeId: string): Promise<void> {
    const targets = this.has("stop-all") ? this.all() : [this.session(nativeId)];
    const status: NativeStatus = this.has("stop-failed")
      ? { state: "ended", reason: "stopped", failed: true }
      : { state: "ended", reason: "stopped" };
    if (!this.has("stop-ignored")) for (const target of targets) target.status = status;
    return Promise.resolve();
  }

  usage(nativeId: string): Promise<Usage> {
    const mine = this.session(nativeId).usage;
    const usage = this.has("usage-of-first") ? (this.all()[0]?.usage ?? mine) : mine;
    this.usageReads += 1;
    const reading: Usage = { ...usage };
    if (this.capabilities.reportsCost && !this.has("cost-missing")) reading.cents = usage.cents ?? 0;
    if (this.has("bad-usage")) reading.inputTokens = -1.5;
    for (const key of Object.keys(reading) as (keyof Usage)[])
      if (this.has(`usage-regresses:${key}`)) reading[key] = 1000 - this.usageReads;
    return Promise.resolve(reading);
  }

  /** accrue adds usage to one session, as a backend does while the session works. */
  accrue(nativeId: string, more: Partial<Usage>): void {
    const { usage } = this.session(nativeId);
    for (const key of Object.keys(more) as (keyof Usage)[]) usage[key] = (usage[key] ?? 0) + (more[key] ?? 0);
  }

  findings(nativeId: string): Promise<string | undefined> {
    return Promise.resolve(this.session(nativeId).findings);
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
    const done = this.has("done-hidden");
    this.session(nativeId).status = done
      ? { state: "idle", reason: "end_turn" }
      : { state: "idle", reason: "end_turn", report: { kind: "done", detail: pull } };
  }

  /** fail makes the backend report an error that ended the session. */
  fail(nativeId: string): void {
    const hidden = this.has("failure-hidden");
    this.session(nativeId).status = hidden ? { state: "ended" } : { state: "ended", reason: "error", failed: true };
  }
}
