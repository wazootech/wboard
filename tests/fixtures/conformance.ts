import { expect } from "bun:test";
import { adapterProblems } from "@/backend/check.ts";
import type { BackendAdapter, StartSpec, Usage } from "@/backend/contract.ts";
import { stateFromNative, transitionFor } from "@/core/lifecycle.ts";
import { parseSpend } from "@/core/spend.ts";

/** Harness is an adapter plus the few things only a test can do to a backend: read what it received and end a session. */
export interface Harness {
  adapter: BackendAdapter;
  /** The messages the backend delivered into a session. */
  received(nativeId: string): string[];
  /** Makes the session end its turn with a done report that carries the pull request link. */
  finish(nativeId: string, pull: string): void | Promise<void>;
  /** Makes the backend report an error that ended the session. */
  fail(nativeId: string): void | Promise<void>;
  /** Makes the session use more, as a backend does while it works. */
  accrue(nativeId: string, more: Partial<Usage>): void | Promise<void>;
}

/** spec is a start request for one task, with fields a test can override. */
export const spec = (over: Partial<StartSpec> = {}): StartSpec => ({
  task: "acme/app#7",
  goal: "Close acme/app#7 with a pull request whose CI is green.",
  model: "model-a",
  budgetCents: 500,
  github: { token: "test-token", expiresAt: 1_000 },
  idempotencyKey: "start-1",
  ...over,
});

const PULL = "https://github.com/acme/app/pull/9";

type Check = (harness: Harness) => Promise<void>;

/**
 * CHECKS is what every adapter must do, whatever its backend (#110, #163). Each check promises one thing; a check that
 * needs a capability the adapter does not claim has nothing to prove and passes. Run them against each adapter.
 */
export const CHECKS: Record<string, Check> = {
  "its shape matches its capabilities": async ({ adapter }) => {
    expect(adapterProblems(adapter)).toEqual([]);
  },

  "start returns a session whose status can be read": async ({ adapter }) => {
    const started = await adapter.start(spec());
    expect(started.nativeId).toBeTruthy();
    expect(await adapter.status(started.nativeId)).toEqual(started.status);
  },

  "a repeated start with the same key returns the same session": async ({ adapter }) => {
    const first = await adapter.start(spec());
    const again = await adapter.start(spec());
    expect(again.nativeId).toBe(first.nativeId);
    const other = await adapter.start(spec({ idempotencyKey: "start-2" }));
    expect(other.nativeId).not.toBe(first.nativeId);
  },

  "each started task gets its own live session": async ({ adapter }) => {
    const first = await adapter.start(spec());
    const second = await adapter.start(spec({ task: "acme/app#8", idempotencyKey: "start-8" }));
    expect(second.nativeId).not.toBe(first.nativeId);
    for (const { nativeId } of [first, second]) {
      expect(["starting", "running"]).toContain((await adapter.status(nativeId)).state);
    }
  },

  "a heartbeat reads the same state until something changes, and usage never shrinks": async ({ adapter }) => {
    const { nativeId } = await adapter.start(spec());
    expect(await adapter.status(nativeId)).toEqual(await adapter.status(nativeId));
    if (!adapter.capabilities.reportsUsage || !adapter.usage) return;
    const before = await adapter.usage(nativeId);
    const after = await adapter.usage(nativeId);
    for (const key of Object.keys(before) as (keyof Usage)[])
      expect(after[key] ?? 0).toBeGreaterThanOrEqual(before[key] ?? 0);
  },

  "a status read of a session that is not there does not report it running": async ({ adapter }) => {
    const state = await adapter.status("no-such-session").then(
      (status) => status.state,
      () => "refused",
    );
    expect(state).not.toBe("running");
  },

  "message, interrupt, stop and usage touch only the session they name": async ({ adapter, received, accrue }) => {
    const first = await adapter.start(spec());
    const second = await adapter.start(spec({ task: "acme/app#8", idempotencyKey: "start-8" }));
    if (adapter.capabilities.canPushMessage && adapter.send) {
      await adapter.send(first.nativeId, "only for the first");
      expect(received(second.nativeId)).toEqual([]);
    }
    if (adapter.capabilities.canInterrupt && adapter.interrupt) {
      await adapter.interrupt(first.nativeId);
      expect((await adapter.status(second.nativeId)).state).toBe("running");
    }
    if (adapter.capabilities.reportsUsage && adapter.usage) {
      await accrue(first.nativeId, { inputTokens: 5 });
      expect((await adapter.usage(first.nativeId)).inputTokens).toBe(5);
      expect((await adapter.usage(second.nativeId)).inputTokens).toBe(0);
    }
    await adapter.stop(first.nativeId);
    expect((await adapter.status(second.nativeId)).state).toBe("running");
  },

  "a pushed message reaches the session, and the push is acknowledged": async ({ adapter, received }) => {
    if (!adapter.capabilities.canPushMessage || !adapter.send) return;
    const { nativeId } = await adapter.start(spec());
    await adapter.send(nativeId, "please rebase");
    expect(received(nativeId)).toEqual(["please rebase"]);
    expect((await adapter.status(nativeId)).state).not.toBe("ended");
  },

  "a message to a session that is not there is refused, not acknowledged": async ({ adapter }) => {
    if (!adapter.capabilities.canPushMessage || !adapter.send) return;
    await expect(adapter.send("no-such-session", "hello")).rejects.toThrow();
  },

  "a done report completes the session with its pull request": async ({ adapter, finish }) => {
    const { nativeId } = await adapter.start(spec());
    await finish(nativeId, PULL);
    expect(transitionFor(await adapter.status(nativeId))).toEqual({
      state: "completed",
      endedBy: "adapter",
      reason: PULL,
    });
  },

  "a backend error fails the session": async ({ adapter, fail }) => {
    const { nativeId } = await adapter.start(spec());
    await fail(nativeId);
    expect(transitionFor(await adapter.status(nativeId)).state).toBe("failed");
  },

  "stop ends the session, and a message to it is then refused": async ({ adapter }) => {
    const { nativeId } = await adapter.start(spec());
    await adapter.stop(nativeId);
    const stopped = await adapter.status(nativeId);
    expect(stopped.state).toBe("ended");
    expect(stateFromNative(stopped, true)).toBe("stopped");
    expect(stateFromNative(stopped)).not.toBe("failed");
    if (adapter.capabilities.canPushMessage && adapter.send)
      await expect(adapter.send(nativeId, "late")).rejects.toThrow();
  },

  "an interrupt pauses the turn without ending the session": async ({ adapter }) => {
    if (!adapter.capabilities.canInterrupt || !adapter.interrupt) return;
    const { nativeId } = await adapter.start(spec());
    await adapter.interrupt(nativeId);
    const { state } = await adapter.status(nativeId);
    expect(state === "idle" || state === "paused").toBe(true);
  },

  "adapter metadata is namespaced under the adapter's ID": async ({ adapter }) => {
    const { meta } = await adapter.start(spec());
    for (const key of Object.keys(meta ?? {})) expect(key).toBe(adapter.id);
  },

  "usage holds whole non-negative counts, and a cost only when the adapter reports one": async ({ adapter }) => {
    if (!adapter.capabilities.reportsUsage || !adapter.usage) return;
    const { nativeId } = await adapter.start(spec());
    const usage = await adapter.usage(nativeId);
    for (const value of Object.values(usage)) expect(Number.isInteger(value) && value >= 0).toBe(true);
    expect(usage.cents !== undefined).toBe(adapter.capabilities.reportsCost);
  },

  // Payer is not part of the adapter contract: a StartSpec carries none and a backend reports none, so wboard decides
  // it. This proves only that what an adapter reports fits a spend row; payer is checked where wboard records it.
  "what the adapter reports fits a spend row for its session": async ({ adapter }) => {
    const { nativeId } = await adapter.start(spec());
    const usage = adapter.capabilities.reportsUsage && adapter.usage ? await adapter.usage(nativeId) : undefined;
    const recorded = parseSpend({
      session: nativeId,
      task: "acme/app#7",
      userId: 42,
      login: "ada",
      payer: "org",
      model: "model-a",
      harness: adapter.id,
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      cacheReadTokens: usage?.cacheReadTokens ?? 0,
      cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
      activeSeconds: usage?.activeSeconds ?? 0,
      cents: usage?.cents ?? 0,
      startedAt: 1_000,
    });
    expect(recorded).toMatchObject({
      session: nativeId,
      harness: adapter.id,
      inputTokens: usage?.inputTokens ?? 0,
      activeSeconds: usage?.activeSeconds ?? 0,
    });
  },
};
