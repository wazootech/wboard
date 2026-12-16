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

  constructor(readonly capabilities: Capabilities = FULL) {}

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
    const session = this.session(nativeId);
    if (session.status.state === "ended") return Promise.reject(new Error("session ended"));
    session.inbox.push(text);
    return Promise.resolve();
  }

  interrupt(nativeId: string): Promise<void> {
    this.session(nativeId).status = { state: "idle", reason: "interrupted" };
    return Promise.resolve();
  }

  stop(nativeId: string): Promise<void> {
    this.session(nativeId).status = { state: "ended", reason: "stopped" };
    return Promise.resolve();
  }

  usage(nativeId: string): Promise<Usage> {
    return Promise.resolve(this.session(nativeId).usage);
  }

  findings(nativeId: string): Promise<string | undefined> {
    return Promise.resolve(this.session(nativeId).findings);
  }

  rotateGitHub(nativeId: string, access: GitHubAccess): Promise<void> {
    this.session(nativeId).github = access;
    return Promise.resolve();
  }
}
