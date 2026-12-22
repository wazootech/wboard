import { expect, test } from "bun:test";
import { overrideWorld } from "./fixtures/override-world.ts";
import { type Sent, waiverPage } from "./fixtures/waiver-card.ts";
import { Node } from "./fixtures/waiver-dom.ts";
import { HEAD, MERGE_SHA, waiverWorld } from "./fixtures/waiver-world.ts";

const terms = {
  decisionSeq: 3,
  outcome: "human",
  reason: "the reviewer asks for a person",
  pullRequest: "https://github.com/acme/app/pull/5",
  headSha: HEAD,
  patchIdentity: `wbdiff-v1:sha256:${"f".repeat(64)}`,
  ownRun: false,
  unreviewedHead: false,
  merge: null as object | null,
  overrides: [] as object[],
};
const serve =
  (over: object = {}) =>
  (sent: Sent) =>
    Response.json(sent.method === "GET" ? { ...terms, ...over } : {});
const review = { round: 1, status: "needs-you", reason: "a person decides", override: "ws_1" };
const task = { url: "https://github.com/acme/app/issues/7", title: "t", assignees: [], pull: { head: HEAD } };
const columns = (shown: object = review, head = HEAD) => [
  { name: "pr", cards: [{ task: { ...task, pull: { head } }, column: "pr", review: shown }] },
];
const settle = () => Bun.sleep(20);

const click = async (node: Node, text: string) => {
  const button = node.find("button", text);
  button.focus();
  button.fire("click");
  await settle();
};
const fill = (node: Node, text = "checked") => {
  const [category, why] = [node.find("select"), node.find("textarea")];
  category.value = "urgent";
  category.fire("change");
  why.value = text;
  why.fire("input");
  return why;
};
const panelOf = (page: ReturnType<typeof waiverPage>) => page.board.querySelector(".override")!;
/** open puts the card on the board and previews the override. */
async function open(answer: (sent: Sent) => Response | Promise<Response> = serve()) {
  const page = waiverPage(answer);
  page.render(columns());
  const node = panelOf(page);
  await click(node, "Override");
  return { page, node };
}

test("only a decision that can be overridden gets the button, never on a local board, and drawing asks nothing", () => {
  const page = waiverPage(serve());
  page.render(columns());
  expect(panelOf(page).has("button", "Override")).toBe(true);
  expect(page.requests).toEqual([]);
  page.render(columns({ ...review, override: undefined }));
  expect(page.board.querySelector(".override")).toBeNull();
  const local = waiverPage(serve(), "");
  local.render(columns());
  expect(local.board.querySelector(".override")).toBeNull();
});

test("the panel says what the gate decided, what would be recorded and that it merges nothing", async () => {
  const { node, page } = await open();
  for (const text of [
    "The gate decided: a person decides. the reviewer asks for a person",
    `Head ${"a".repeat(12)} · reviewed: yes`,
    "This is not your own run.",
    "Not merged yet.",
    "Recording merges nothing and can't be deleted.",
    "I accept the risk",
  ])
    expect(node.textContent).toContain(text);
  expect(node.textContent).not.toContain("undefined");
  expect(node.find("button", "Record override").disabled).toBe(true);
  expect(page.focus.node).toBe(node.find("select"));
});

test("own run, an unreviewed head, a merge and earlier overrides each read plainly", async () => {
  const past = { by: "p1", reasonCategory: "urgent", headSha: HEAD, at: 0, applies: true };
  const overrides = [
    past,
    { ...past, applies: false, merge: {}, yours: true },
    { ...past, byLogin: "grace" },
    { ...past, headSha: "d".repeat(40), applies: false },
  ];
  for (const [unreviewedHead, reviewed] of [
    [true, "no"],
    ["unknown", "unknown"],
  ])
    expect((await open(serve({ unreviewedHead }))).node.textContent).toContain(`reviewed: ${reviewed}`);
  const { node } = await open(serve({ ownRun: true, outcome: "iterate", overrides }));
  expect(node.textContent).toContain("This is your own run.");
  expect(node.textContent).toContain("send it back to the writer");
  expect(node.textContent).toContain("before the merge: Urgent, head aaaaaaaaaaaa: still applies.");
  expect(node.textContent).toContain(
    "after the merge: Urgent, head aaaaaaaaaaaa: no longer applies: the patch changed",
  );
  expect(node.textContent).toContain("head dddddddddddd: no longer applies: a new push since.");
  for (const who of ["another person,", "you,", "grace,"])
    expect(node.textContent).toContain(`Earlier override by ${who}`);
  expect(node.textContent).not.toContain("p1");
  for (const [bySelf, who] of [
    [true, "you merged it"],
    [false, "someone else merged it"],
    ["unknown", "who merged it is unknown"],
  ]) {
    const shown = (await open(serve({ merge: { sha: MERGE_SHA, bySelf } }))).node;
    expect(shown.textContent).toContain(`Already merged (${"c".repeat(12)}): ${who}.`);
  }
});

test("the preview shows what a gap leaves to decide, beside the reason (#251)", async () => {
  const question = "Did anything check this change?";
  const { node } = await open(serve({ question }));
  expect(node.textContent).toContain(terms.reason);
  expect(node.textContent).toContain(question);
});

test("a late preview leaves focus where the person moved it", async () => {
  const late = Promise.withResolvers<Response>();
  const { page, node } = await open(() => late.promise);
  const elsewhere = new Node("input", page.focus);
  elsewhere.focus();
  late.resolve(Response.json(terms));
  await settle();
  expect(node.has("select")).toBe(true);
  expect(page.focus.node).toBe(elsewhere);
});

test("a double click records once, keeps focus on the card and offers the button again", async () => {
  const { page, node } = await open();
  fill(node);
  const record = node.find("button", "Record override");
  record.focus();
  record.fire("click");
  record.fire("click");
  await settle();
  expect(page.requests.filter((r) => r.method === "POST")).toHaveLength(1);
  expect(node.textContent).toContain("Override recorded. Nothing was merged.");
  expect(page.focus.node).toBe(node.find("button", "Override"));
});

test("a refusal shows its reason and keeps what was typed for the next preview", async () => {
  const { node } = await open((sent) =>
    sent.method === "GET" ? serve()(sent) : Response.json({ error: "the head changed" }, { status: 409 }),
  );
  fill(node, "my words");
  await click(node, "Record override");
  expect(node.textContent).toContain("Refused: the head changed");
  expect(node.has("textarea")).toBe(false);
  await click(node, "Override");
  expect(node.find("textarea").value).toBe("my words");
  expect(node.find("select").value).toBe("urgent");
  await click(node, "Cancel");
  expect(node.has("textarea")).toBe(false);
});

test("a refresh keeps the panel, its focused field and no scroll; a new push replaces it", async () => {
  const { page, node } = await open();
  const why = fill(node);
  why.focus();
  page.render(columns());
  expect(panelOf(page)).toBe(node);
  expect(page.focus.node).toBe(why);
  page.render(columns(review, "d".repeat(40)));
  const next = panelOf(page);
  expect(next).not.toBe(node);
  expect(next.textContent).toContain("The card changed");
  expect(page.focus.node).toBe(next.find("button", "Override"));
  expect(next.find("button", "Override").focusedWith).toEqual({ preventScroll: true });
});

test("the board waits while the reason is being composed", async () => {
  const { page, node } = await open();
  const why = fill(node);
  why.fire("compositionstart");
  page.render(columns());
  expect(page.rendered).toHaveLength(1);
  why.fire("compositionend");
  expect(page.rendered).toHaveLength(2);
});

test("what the panel sends is what the server takes, before and after a merge by hand", async () => {
  const identity = await (await waiverWorld()).gateIdentity();
  const record = { headSha: HEAD, patchIdentity: identity };
  const w = await overrideWorld("human", {}, [record], { verdictId: "vd_0" });
  const { page, node } = await open(async (sent) => {
    const verb = sent.url.endsWith("gate-override") ? "gate-override" : "override-gate";
    const got = await w.send(verb, { body: sent.body });
    return Response.json(got.body, { status: got.status });
  });
  fill(node);
  await click(node, "Record override");
  await click(node, "Override");
  fill(node);
  Object.assign(w.gh, { merged: true, pullState: "closed" });
  await click(node, "Record override");
  expect(node.textContent).toContain("merged since the preview");
  await click(node, "Override");
  await click(node, "Record override");
  expect(node.textContent).toContain("Override recorded");
  expect(w.events().map((e) => e.detail.after_merge)).toEqual<unknown[]>([undefined, true]);
  expect(page.requests.at(-1)!.body).toMatchObject({ mergeSha: MERGE_SHA, why: "checked" });
});

test("terms that arrive for a replaced panel are dropped", async () => {
  const late = Promise.withResolvers<Response>();
  const { page } = await open(() => late.promise);
  page.render(columns(review, "d".repeat(40)));
  late.resolve(Response.json(terms));
  await settle();
  page.render(columns(review, "e".repeat(40)));
  expect(panelOf(page).textContent).not.toContain("The card changed");
});

test("the reader is not moved by a refresh while a panel is open", async () => {
  const { page, node } = await open();
  fill(node).focus();
  page.scroll.y = 400;
  page.render(columns());
  expect(page.scroll.y).toBe(400);
});

test("a new reason or a new reviewed head alone replaces the panel", () => {
  const page = waiverPage(serve());
  const first = page.overrideControl(review, HEAD);
  const reason = page.overrideControl({ ...review, reason: "another" }, HEAD);
  expect(reason).not.toBe(first);
  expect(page.overrideControl({ ...review, reason: "another", head: "d".repeat(40) }, HEAD)).not.toBe(reason);
});

test("a record that lands after a push still says it was recorded, and the next form is empty", async () => {
  const late = Promise.withResolvers<Response>();
  const { page, node } = await open((sent) => (sent.method === "GET" ? serve()(sent) : late.promise));
  fill(node);
  await click(node, "Record override");
  page.render(columns(review, "d".repeat(40)));
  late.resolve(Response.json({}));
  await settle();
  const next = panelOf(page);
  expect(next).not.toBe(node);
  expect(next.textContent).toContain("Override recorded. Nothing was merged.");
  await click(next, "Override");
  expect(next.find("textarea").value).toBe("");
  expect(next.find("select").value).toBe("");
});

test("the section off the board offers each item the same panel, and is gone when empty", async () => {
  const items = [{ task: "acme/app#9", url: "https://github.com/acme/app/issues/9", review }];
  const page = waiverPage(serve());
  page.render([], true, items);
  expect(page.section.hidden).toBe(false);
  expect(page.section.textContent).toContain("Not on the board");
  expect(page.section.textContent).toContain("acme/app#9");
  const node = page.section.querySelector(".override")!;
  await click(node, "Override");
  const why = fill(node);
  why.focus();
  // A partial view carries no list and leaves it; a whole one keeps the same panel and its focus.
  page.render([], false);
  page.render([], true, items);
  expect(page.section.querySelector(".override")).toBe(node);
  expect(page.focus.node).toBe(why);
  why.fire("compositionstart");
  page.render([], true, []);
  why.fire("compositionend");
  expect(page.section.hidden).toBe(true);
  expect(page.section.textContent).toBe("");
});
