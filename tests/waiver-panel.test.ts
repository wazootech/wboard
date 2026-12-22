import { expect, test } from "bun:test";
import { type Sent, waiverPage } from "./fixtures/waiver-card.ts";
import { Node } from "./fixtures/waiver-dom.ts";

const HEAD = "a".repeat(40);
const failed = { runId: "ws_1", state: "settlement_failed", unsettled: ["diff_incomplete (acme/app)"] };
const terms = {
  unsettled: [{ repository: "acme/app", failure: "diff_incomplete" }],
  pullRequest: "https://github.com/acme/app/pull/5",
  headSha: HEAD,
  patchIdentity: `wbdiff-v1:sha256:${"f".repeat(64)}`,
  ownRun: false,
  withdrawn: [],
  sealId: "seal_1",
};
const waiver = { id: "waiver_1", signerLogin: "ada", reasonCategory: "other", expiresAt: 4e12, headSha: HEAD };
const serve = (sent: Sent) => Response.json(sent.method === "GET" ? terms : {});
const settle = () => Bun.sleep(5);
const task = { url: "https://github.com/acme/app/issues/7", title: "t", assignees: [], pull: { head: HEAD } };
const columns = (evidence: object) => [{ name: "pr", cards: [{ task, column: "pr", evidence }] }];

const click = async (node: Node, text: string) => {
  const button = node.find("button", text);
  button.focus();
  button.fire("click");
  await settle();
};
const fill = (node: Node) => {
  const [category, why] = [node.find("select"), node.find("textarea")];
  category.value = "other";
  category.fire("change");
  why.value = "checked";
  why.fire("input");
  return why;
};
/** open shows the panel on the board and previews it. */
async function open(answer = serve) {
  const page = waiverPage(answer);
  page.render(columns(failed));
  const node = page.board.querySelector(".waiver")!;
  await click(node, "Waive evidence");
  return { page, node };
}

test("a preview of someone else's run prints no stray word, and takes focus only from its own panel", async () => {
  const { page, node } = await open();
  expect(node.textContent).not.toContain("undefined");
  expect(node.textContent).not.toContain("You started this run.");
  expect(page.focus.node).toBe(node.find("select"));

  const late = Promise.withResolvers<Response>();
  const slow = waiverPage(() => late.promise);
  slow.render(columns(failed));
  const panel = slow.board.querySelector(".waiver")!;
  await click(panel, "Waive evidence");
  const elsewhere = new Node("input", slow.focus);
  elsewhere.focus();
  late.resolve(Response.json(terms));
  await settle();
  expect(panel.has("select")).toBe(true);
  expect(slow.focus.node).toBe(elsewhere);
});

test("a second click while signing sends nothing more, and focus stays on the card", async () => {
  const { page, node } = await open();
  fill(node);
  const sign = node.find("button", "Sign waiver");
  sign.focus();
  sign.fire("click");
  sign.fire("click");
  await settle();
  expect(page.requests.filter((r) => r.method === "POST")).toHaveLength(1);
  expect(page.refreshes()).toBe(1);
  expect(node.contains(page.focus.node)).toBe(true);
  // The refresh brings the waiver: focus moves to the new panel's button.
  page.render(columns({ ...failed, waiver }));
  expect(page.focus.node?.textContent).toBe("Withdraw waiver");

  const panel = page.board.querySelector(".waiver")!;
  await click(panel, "Withdraw waiver");
  await click(panel, "Confirm withdrawal");
  expect(panel.contains(page.focus.node)).toBe(true);
  page.render(columns({ ...failed, waiver: { ...waiver, withdrawn: true } }));
  expect(page.focus.node?.textContent).toBe("Waive evidence");
});

test("a refresh keeps the focused field", async () => {
  const { page, node } = await open();
  const why = fill(node);
  why.focus();
  page.render(columns(failed));
  expect(page.focus.node).toBe(why);
});

test("a change to the waiver or to its standing replaces the panel", () => {
  const page = waiverPage(serve);
  const first = page.waiverControl({ ...failed, waiver }, HEAD);
  expect(page.waiverControl({ ...failed, waiver: { ...waiver, id: "waiver_2" } }, HEAD)).not.toBe(first);
  const held = page.waiverControl({ ...failed, waiver }, HEAD)!;
  const realNow = Date.now;
  Date.now = () => waiver.expiresAt + 1;
  try {
    const expired = page.waiverControl({ ...failed, waiver }, HEAD)!;
    expect(expired).not.toBe(held);
    expect(expired.textContent).toContain("Waiver expired");
  } finally {
    Date.now = realNow;
  }
});

test("a refusal that arrives after the card changed shows on the card", async () => {
  const late = Promise.withResolvers<Response>();
  const { page, node } = await open((sent) => (sent.method === "GET" ? serve(sent) : (late.promise as never)));
  fill(node);
  await click(node, "Sign waiver");
  page.render(columns({ ...failed, unsettled: ["other"] }));
  late.resolve(Response.json({ error: "the patch changed" }, { status: 409 }));
  await settle();
  const now = page.board.querySelector(".waiver")!;
  expect(now).not.toBe(node);
  expect(now.textContent).toContain("Refused: the patch changed");
});

test("the board waits while the reason is being composed, and not after its box is gone", async () => {
  const late = Promise.withResolvers<Response>();
  const { page, node } = await open((sent) => (sent.method === "GET" ? serve(sent) : (late.promise as never)));
  const why = fill(node);
  await click(node, "Sign waiver");
  why.fire("compositionstart");
  page.render(columns({ ...failed, waiver }), true);
  expect(page.rendered).toHaveLength(1);
  // The reply removes the box, which then never says composition ended.
  late.resolve(Response.json({}));
  await settle();
  expect(page.composing()).toBe(false);
  expect(page.rendered).toHaveLength(2);
  // The held-back view still says it was whole, so Start blocks of departed work items go.
  expect(page.dropped()).toBe(1);
});

test("the card passes its head and waiver on, and a local board offers no waiver", () => {
  const review = { round: 1, status: "merged", waiverId: "waiver_1" };
  const shown = { task: { ...task, pull: { head: "b".repeat(40) } }, column: "pr", review };
  const evidence = { ...failed, waiver };
  const row = waiverPage(serve).card({ ...shown, evidence });
  expect(row.textContent).toContain("merged on waived evidence, by ada: other");
  expect(row.textContent).toContain("Waiver for an earlier head");
  const local = waiverPage(serve, "").card({ ...shown, evidence });
  expect(local.querySelector(".waiver")).toBeNull();
});

test("the board catches up when composing ends, and only the composing panel ends it", async () => {
  const { page, node } = await open();
  const other = page.waiverControl({ ...failed, runId: "ws_2" }, HEAD)!;
  const why = fill(node);
  why.fire("compositionstart");
  page.render(columns(failed));
  // Another panel redrawing its buttons does not end this one's composition.
  await click(other, "Waive evidence");
  await click(other, "Cancel");
  expect(page.composing()).toBe(true);
  expect(page.rendered).toHaveLength(1);
  why.fire("compositionend");
  expect(page.composing()).toBe(false);
  expect(page.rendered).toHaveLength(2);
});

test("a refusal hands focus to the button again, unless the person has moved on", async () => {
  for (const stays of [true, false]) {
    const late = Promise.withResolvers<Response>();
    const { page, node } = await open((sent) => (sent.method === "GET" ? serve(sent) : (late.promise as never)));
    fill(node);
    await click(node, "Sign waiver");
    const elsewhere = new Node("input", page.focus);
    if (!stays) elsewhere.focus();
    late.resolve(Response.json({ error: "no" }, { status: 409 }));
    await settle();
    expect(page.focus.node).toBe(stays ? node.find("button", "Waive evidence") : elsewhere);
  }
});

test("a sign that lands mid-composition keeps focus on the card", async () => {
  const late = Promise.withResolvers<Response>();
  const { page, node } = await open((sent) => (sent.method === "GET" ? serve(sent) : (late.promise as never)));
  const why = fill(node);
  await click(node, "Sign waiver");
  why.focus();
  why.fire("compositionstart");
  page.render(columns({ ...failed, waiver }));
  late.resolve(Response.json({}));
  await settle();
  expect(page.focus.node?.textContent).toBe("Withdraw waiver");
});

test("a refresh hands the message box its focus back without scrolling", () => {
  const page = waiverPage(serve);
  const held = [{ name: "pr", cards: [{ task: { ...task, id: "acme/app#7" }, holder: {}, column: "pr" }] }];
  page.render(held);
  const box = page.board.querySelector("input")!;
  box.focus();
  page.render(held);
  const next = page.board.querySelector("input")!;
  expect(next).not.toBe(box);
  expect(page.focus.node).toBe(next);
  expect(next.focusedWith).toEqual({ preventScroll: true });
});
