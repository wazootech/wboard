import { describe, expect, test } from "bun:test";
import { adapterProblems } from "@/backend/check.ts";
import type { Capabilities } from "@/backend/contract.ts";
import { CHECKS, type Harness, spec } from "./fixtures/conformance.ts";
import { FakeAdapter, type Fault } from "./fixtures/fake-adapter.ts";

const harness = (capabilities?: Capabilities, faults: Fault[] = []): Harness => {
  const fake = new FakeAdapter(capabilities, faults);
  return {
    adapter: fake,
    received: (id) => fake.received(id),
    finish: (id, pull) => fake.finish(id, pull),
    fail: (id) => fake.fail(id),
  };
};

describe("the fake adapter conforms to the adapter contract", () => {
  for (const [name, check] of Object.entries(CHECKS)) test(name, () => check(harness()));
});

/** Each fault breaks one promise, and the check that guards that promise must fail. */
const BROKEN: [Fault, string][] = [
  ["drop-message", "a pushed message reaches the session, and the push is acknowledged"],
  ["send-unknown", "a message to a session that is not there is refused, not acknowledged"],
  ["send-after-end", "stop ends the session, and a message to it is then refused"],
  ["stop-ignored", "stop ends the session, and a message to it is then refused"],
  ["interrupt-ends", "an interrupt pauses the turn without ending the session"],
  ["bad-usage", "usage holds whole non-negative counts, and a cost only when the adapter reports one"],
  ["usage-regresses", "a heartbeat reads the same state until something changes, and usage never shrinks"],
  ["done-hidden", "a done report completes the session with its pull request"],
  ["failure-hidden", "a backend error fails the session"],
];

describe("a broken capability in the fake fails the matching check", () => {
  for (const [fault, name] of BROKEN) {
    test(fault, async () => {
      await expect(CHECKS[name]?.(harness(undefined, [fault]))).rejects.toThrow();
    });
  }

  test("bad usage also cannot be recorded as spend", async () => {
    await expect(
      CHECKS["what the adapter reports can be recorded as the payer's spend"]?.(harness(undefined, ["bad-usage"])),
    ).rejects.toThrow();
  });

  test("claiming a cost the adapter does not report fails", async () => {
    const costly = { ...new FakeAdapter().capabilities, reportsCost: true };
    await expect(
      CHECKS["usage holds whole non-negative counts, and a cost only when the adapter reports one"]?.(harness(costly)),
    ).rejects.toThrow();
  });

  test("claiming push without a send operation fails the shape check", async () => {
    const adapter = new FakeAdapter();
    const broken = { id: adapter.id, capabilities: adapter.capabilities, start: adapter.start, status: adapter.status };
    await expect(
      CHECKS["its shape matches its capabilities"]?.({ ...harness(), adapter: { ...broken, stop: adapter.stop } }),
    ).rejects.toThrow();
  });

  test("an adapter that does not claim push, interrupt, or usage is not held to them", async () => {
    const quiet: Capabilities = {
      canPushMessage: false,
      canPollInbox: true,
      canInterrupt: false,
      canResume: false,
      reportsUsage: false,
      reportsCost: false,
      deliveryLatencyMs: 0,
    };
    for (const check of Object.values(CHECKS))
      await check(harness(quiet, ["drop-message", "interrupt-ends", "bad-usage"]));
  });
});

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
    expect(adapter.sessions.get(nativeId)?.github?.token).toBe("test-token-2");
  });
});
