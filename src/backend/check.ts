import type { BackendAdapter, Capabilities } from "@/backend/contract.ts";

/** NEEDS pairs each capability with the operation it promises, so a flag can never claim an operation that is absent. */
const NEEDS: [keyof Capabilities, keyof BackendAdapter][] = [
  ["canPushMessage", "send"],
  ["canInterrupt", "interrupt"],
  ["reportsUsage", "usage"],
];

/** ADAPTER_ID is the shape of an adapter ID: short, lower case, safe as a key and in logs. */
const ADAPTER_ID = /^[a-z][a-z0-9-]{1,39}$/;

/**
 * adapterProblems lists what is wrong with an adapter's shape: a bad ID, a capability without its operation, or an
 * impossible latency. An empty list means wboard may use it.
 */
export function adapterProblems(adapter: BackendAdapter): string[] {
  const problems: string[] = [];
  if (!ADAPTER_ID.test(adapter.id))
    problems.push(`adapter ID "${adapter.id}" is not lower-case letters, digits, and -`);
  for (const [flag, operation] of NEEDS) {
    if (adapter.capabilities[flag] && typeof adapter[operation] !== "function") {
      problems.push(`${flag} is set but ${String(operation)} is missing`);
    }
  }
  const latency = adapter.capabilities.deliveryLatencyMs;
  if (!Number.isFinite(latency) || latency < 0) problems.push("deliveryLatencyMs must be a finite number ≥ 0");
  return problems;
}
