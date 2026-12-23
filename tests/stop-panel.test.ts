import { expect, test } from "bun:test";
import { type Sent, waiverPage } from "./fixtures/waiver-card.ts";
import type { Node } from "./fixtures/waiver-dom.ts";

const task = { id: "acme/app#7", url: "https://github.com/acme/app/issues/7", title: "t", assignees: [] };
const cloud = { delegation: "dlg_1", runs: 1 };
const host = { ...cloud, host: "desk" };
const columns = (stop?: object) => [{ name: "pr", cards: [{ task, column: "pr", stop }] }];
const settle = () => Bun.sleep(5);
const click = async (node: Node, text: string) => {
  const button = node.find("button", text);
  button.focus();
  button.fire("click");
  await settle();
};
const panel = (page: ReturnType<typeof waiverPage>) => page.board.querySelector(".stop")!;
const open = async (stop: object, answer: (sent: Sent) => Response | Promise<Response>, signOut?: string) => {
  const page = waiverPage(answer, signOut);
  page.render(columns(stop));
  await click(panel(page), "Stop");
  return page;
};
const stops = () => Response.json({ unstopped: [] });

test("Stop asks once, keeps the question and the focus across a refresh, and sends one retraction", async () => {
  const page = await open(cloud, stops);
  expect(page.requests).toEqual([]);
  expect(panel(page).textContent).toContain("the approval is withdrawn, and pushed work stays");
  expect(page.focus.node?.textContent).toBe("Keep it running");
  page.render(columns(cloud));
  expect(page.focus.node?.textContent).toBe("Keep it running");
  // The card's facts change: the question stays open, and the keyboard lands on the button that stops nothing.
  page.render(columns({ ...cloud, runs: 2 }));
  expect(page.focus.node?.textContent).toBe("Keep them running");
  page.render(columns(cloud));
  await click(panel(page), "Stop the run");
  expect(page.requests).toEqual([
    { url: "api/delegations/dlg_1/retract", method: "POST", token: "tok", body: { reason: "stopped from the board" } },
  ]);
  expect(page.refreshes()).toBe(1);
  page.render(columns());
  expect(panel(page).textContent).toContain("Stopped, and the approval is withdrawn. Pushed work stays.");
  expect(page.focus.node?.textContent).toBe("Dismiss");
});

test("Keep it running sends nothing, and a new approval's run asks its own question", async () => {
  const page = await open(cloud, stops);
  await click(panel(page), "Keep it running");
  expect(page.focus.node?.textContent).toBe("Stop");
  await click(panel(page), "Stop");
  page.render(columns({ ...cloud, delegation: "dlg_2" }));
  expect(panel(page).has("button", "Stop the run")).toBe(false);
  expect(page.requests).toEqual([]);
});

test("an offline host's run is told to stop, not stopped, and the line goes when the run does", async () => {
  const why = "the host desk is offline and has not confirmed the stop; it is told to stop when it reconnects";
  const page = await open(host, () => Response.json({ unstopped: [why] }));
  await click(panel(page), "Stop the run");
  page.render(columns({ ...host, stopping: true }));
  expect(panel(page).textContent).toContain(`Approval withdrawn. Not stopped yet: ${why}.`);
  expect(panel(page).has("button", "Stop")).toBe(false);
  page.render(columns());
  expect(page.board.querySelector(".stop")).toBeNull();
});

test("a host run that ended says the host was told, and a stop someone else asked for is not called done", async () => {
  const page = await open(host, stops);
  await click(panel(page), "Stop the run");
  page.render(columns());
  expect(panel(page).textContent).toContain("desk was told to stop it");

  const other = waiverPage(stops);
  other.render(columns({ ...host, stopping: true }));
  expect(panel(other).textContent).toContain(
    "Approval withdrawn. The run has not ended yet. desk has not confirmed the stop",
  );
});

test("a refusal and a lost answer are said, and Stop stays offered", async () => {
  const refused = await open(cloud, () => Response.json({ error: "only the delegator" }, { status: 403 }));
  await click(panel(refused), "Stop the run");
  expect(panel(refused).textContent).toContain("Refused: only the delegator");
  expect(refused.focus.node?.textContent).toBe("Stop");

  const lost = await open(cloud, () => Promise.reject(new Error("offline")));
  await click(panel(lost), "Stop the run");
  expect(panel(lost).textContent).toContain("may or may not be stopping");
  expect(panel(lost).has("button", "Stop")).toBe(true);
});

test("a card with nothing to stop, and a local board, draw no Stop", () => {
  for (const [stop, signOut] of [
    [undefined, "/signout"],
    [cloud, ""],
  ] as const) {
    const page = waiverPage(stops, signOut);
    page.render(columns(stop));
    expect(page.board.querySelector(".stop")).toBeNull();
  }
});

test("a run that had already finished is not called stopped, and a second Stop says the approval is already withdrawn", async () => {
  const none = await open(cloud, () => Response.json({ ended: 0, unstopped: [] }));
  await click(panel(none), "Stop the run");
  none.render(columns());
  expect(panel(none).textContent).toContain("Nothing was running any more.");

  const error = "approval already withdrawn, so it cannot be retracted";
  const again = await open(cloud, () => Response.json({ error }, { status: 409 }));
  await click(panel(again), "Stop the run");
  expect(panel(again).textContent).toContain("Approval already withdrawn.");
  expect(panel(again).textContent).not.toContain("Refused");
  // The run is still live on a host that has not confirmed: that line shows, not the answer to the second Stop.
  again.render(columns({ ...host, stopping: true }));
  expect(panel(again).textContent).toContain("The run has not ended yet. desk has not confirmed the stop");
  expect(panel(again).has("button", "Dismiss")).toBe(false);
});

test("an old answer goes when a new approval's run is on the card", async () => {
  const page = await open(cloud, stops);
  await click(panel(page), "Stop the run");
  page.render(columns({ ...cloud, delegation: "dlg_2" }));
  expect(panel(page).textContent).not.toContain("Pushed work stays.");
  expect(panel(page).has("button", "Stop")).toBe(true);
  // Nor does it come back when the new run ends.
  page.render(columns());
  expect(page.board.querySelector(".stop")).toBeNull();
});
