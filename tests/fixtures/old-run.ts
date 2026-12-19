import { SEEDED } from "./memory-sql.ts";

/** OldRow is a `sessions` row as stored before runs had a `kind`: the `detail` JSON and the columns beside it. */
export interface OldRow {
  id: string;
  task: string;
  state: string;
  intentKey: string;
  delegation: string | null;
  legacy: 0 | 1;
  detail: Record<string, unknown>;
}

const base = {
  task: "acme/app#7",
  userId: 42,
  pilot: "ada",
  githubActor: "ada",
  harness: "claude",
  model: "model-a",
  payer: "org",
  nativeId: "",
  state: "running",
  capabilities: {
    canPushMessage: false,
    canPollInbox: true,
    canInterrupt: false,
    canResume: false,
    reportsUsage: false,
  },
  budgetCents: 500,
  startedAt: 864_000_000,
  heartbeatAt: 864_000_000,
};

const row = (id: string, over: Record<string, unknown>, delegation: string | null, legacy: 0 | 1): OldRow => ({
  id,
  task: "acme/app#7",
  state: "running",
  intentKey: `old|${id}`,
  delegation,
  legacy,
  detail: { ...base, id, intentKey: `old|${id}`, ...over },
});

/** OLD_ROWS are three rows in the JSON the code wrote before `kind`: a cloud run, a host run, and a legacy run. */
export const OLD_ROWS: OldRow[] = [
  row("ws_old_cloud", { adapter: "managed-agents", delegation: SEEDED }, SEEDED, 0),
  row(
    "ws_old_host",
    {
      adapter: "host",
      delegation: SEEDED,
      nativeId: "host_1",
      startedAt: 864_000_002,
      capabilities: {
        ...base.capabilities,
        canPollInbox: false,
        reportsUsage: true,
        reportsCost: true,
        deliveryLatencyMs: 0,
      },
      meta: { host: { login: "ada", machine: "laptop", harness: "claude" } },
    },
    SEEDED,
    0,
  ),
  row("ws_old_legacy", { adapter: "managed-agents", startedAt: 864_000_004 }, null, 1),
];
