import { describe, expect, test } from "bun:test";
import { adapterProblems } from "@/backend/check.ts";
import type { BackendAdapter, StartSpec } from "@/backend/contract.ts";
import { FakeAdapter } from "./fixtures/fake-adapter.ts";

const spec = (over: Partial<StartSpec> = {}): StartSpec => ({
  task: "acme/app#7",
  goal: "Close acme/app#7 with a pull request whose CI is green.",
  model: "model-a",
  budgetCents: 500,
  payerKey: "test-key",
  github: { token: "test-token", expiresAt: 1_000 },
  idempotencyKey: "start-1",
  ...over,
});

/**
 * conformance checks what every adapter must do, whatever its backend. Run it against each adapter (#110); here it
 * runs against the fake.
 */
function conformance(name: string, make: () => BackendAdapter) {
  describe(`${name} conforms to the adapter contract`, () => {
    test("its shape matches its capabilities", () => {
      expect(adapterProblems(make())).toEqual([]);
    });

    test("start returns a session whose status can be read", async () => {
      const adapter = make();
      const started = await adapter.start(spec());
      expect(started.nativeId).toBeTruthy();
      expect(await adapter.status(started.nativeId)).toEqual(started.status);
    });

    test("a repeated start with the same key returns the same session", async () => {
      const adapter = make();
      const first = await adapter.start(spec());
      const again = await adapter.start(spec());
      expect(again.nativeId).toBe(first.nativeId);
      const other = await adapter.start(spec({ idempotencyKey: "start-2" }));
      expect(other.nativeId).not.toBe(first.nativeId);
    });

    test("stop ends the session", async () => {
      const adapter = make();
      const { nativeId } = await adapter.start(spec());
      await adapter.stop(nativeId);
      expect((await adapter.status(nativeId)).state).toBe("ended");
    });

    test("adapter metadata is namespaced under the adapter's ID", async () => {
      const adapter = make();
      const { meta } = await adapter.start(spec());
      for (const key of Object.keys(meta ?? {})) expect(key).toBe(adapter.id);
    });

    test("usage, when reported, holds whole non-negative counts", async () => {
      const adapter = make();
      if (!adapter.capabilities.reportsUsage || !adapter.usage) return;
      const { nativeId } = await adapter.start(spec());
      for (const value of Object.values(await adapter.usage(nativeId))) {
        expect(Number.isInteger(value) && value >= 0).toBe(true);
      }
    });
  });
}

conformance("the fake adapter", () => new FakeAdapter());

describe("adapterProblems", () => {
  test("a capability without its operation is a problem", () => {
    const adapter = new FakeAdapter();
    const broken = { id: adapter.id, capabilities: adapter.capabilities, start: adapter.start, status: adapter.status };
    expect(adapterProblems({ ...broken, stop: adapter.stop })).toEqual([
      "canPushMessage is set but send is missing",
      "canInterrupt is set but interrupt is missing",
      "reportsUsage is set but usage is missing",
    ]);
  });

  test("a bad ID or latency is a problem", () => {
    const adapter = new FakeAdapter({ ...new FakeAdapter().capabilities, deliveryLatencyMs: -1 });
    const renamed = Object.assign(Object.create(adapter) as FakeAdapter, { id: "Bad ID" });
    expect(adapterProblems(renamed)).toHaveLength(2);
  });

  test("a session stays reachable after a GitHub token rotation", async () => {
    const adapter = new FakeAdapter();
    const { nativeId } = await adapter.start(spec());
    await adapter.rotateGitHub(nativeId, { token: "test-token-2" });
    expect(adapter.sessions.get(nativeId)?.github.token).toBe("test-token-2");
  });
});
