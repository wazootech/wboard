import { expect, test } from "bun:test";
import { holdBody } from "@/core/hold.ts";
import { createTools } from "@/mcp/tools.ts";
import { toHolder } from "@/presence/holders.ts";
import { parseInput } from "@/presence/input.ts";
import { PresenceStore } from "@/presence/store.ts";
import type { PresenceInput, PresenceRecord } from "@/presence/types.ts";

const INPUT: PresenceInput = {
  task: "acme/app#1",
  session: "s1",
  harness: "claude-code",
  agent: "claude",
  activity: "claimed",
};

/** put claims in a store and returns the record. */
function put(store: PresenceStore, over: Partial<PresenceRecord> = {}): PresenceRecord {
  const result = store.put("bob", { ...INPUT, ...over });
  if (!result.ok) throw new Error("held");
  return result.record;
}

test("a claim takes only the two payers, and never a client's word that it is a run", () => {
  expect(parseInput("acme/app#1", { ...INPUT, payer: "personal" }).payer).toBe("personal");
  expect(parseInput("acme/app#1", INPUT).payer).toBeUndefined();
  expect(() => parseInput("acme/app#1", { ...INPUT, payer: "someone" })).toThrow("payer must be");
  expect(parseInput("acme/app#1", { ...INPUT, run: true })).not.toHaveProperty("run");
  expect(() => holdBody("acme/app#1", { ...INPUT, payer: "someone" }, "claimed")).toThrow("payer must be");
});

test("a heartbeat keeps the reported payer, and a new report replaces it", () => {
  const store = new PresenceStore();
  put(store, { payer: "personal" });
  expect(put(store).payer).toBe("personal");
  expect(put(store, { payer: "org" }).payer).toBe("org");
});

test("a run never carries a reported payer", () => {
  const store = new PresenceStore();
  put(store, { payer: "personal" });
  expect(put(store, { payer: "personal", run: true }).payer).toBeUndefined();
});

test("a card says the payer, that none was reported, or nothing for a run or a person", () => {
  const shown = (over: Partial<PresenceRecord>) => toHolder(put(new PresenceStore(), over), 0).payer;
  expect(shown({ payer: "personal" })).toBe("personal");
  expect(shown({})).toBe("unreported");
  expect(shown({ run: true })).toBeUndefined();
  expect(shown({ agent: undefined, harness: "human" })).toBeUndefined();
});

test("a claim without a payer is asked for one, and an update can give it", async () => {
  const store = new PresenceStore();
  const presence = { put: async (input: PresenceInput) => put(store, input) };
  const deps = { presence: () => presence as never, next: async () => [], client: () => ({}), session: "s1" };
  const tools = createTools(deps);
  const use = (name: string, args: object) => tools.find((tool) => tool.name === name)!.run({ ...args });
  expect(await use("wboard_claim", { task: INPUT.task })).toContain("payer not reported");
  await use("wboard_update", { task: INPUT.task, note: "reading", payer: "personal" });
  expect(store.list()[0]?.payer).toBe("personal");
  expect(await use("wboard_claim", { task: INPUT.task })).not.toContain("payer not reported");
});

test("the page says who reported the payer", async () => {
  const page = await Bun.file("src/web/page.html").text();
  for (const text of ["reported by the session", "Payer not reported", "payer(holder)"]) expect(page).toContain(text);
});
