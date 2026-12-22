import { expect, test } from "bun:test";
import { type Sent, waiverPage } from "./fixtures/waiver-card.ts";
import type { Node } from "./fixtures/waiver-dom.ts";

const HEAD = "a".repeat(40);
const failed = { runId: "ws_1", state: "settlement_failed", unsettled: ["diff_incomplete (acme/app)"] };
const terms = {
  runId: "ws_1",
  sealId: "seal_1",
  unsettled: [{ repository: "acme/app", failure: "diff_incomplete" }],
  pullRequest: "https://github.com/acme/app/pull/5",
  headSha: HEAD,
  patchIdentity: `wbdiff-v1:sha256:${"f".repeat(64)}`,
  ownRun: true,
  withdrawn: ["waiver_old"],
};
const serve = (sent: Sent) => Response.json(sent.method === "GET" ? terms : { waiverId: "waiver_new" });
const settle = () => Bun.sleep(5);

const click = async (node: Node, text: string) => {
  node.find("button", text).fire("click");
  await settle();
};
const fill = (node: Node, why: string) => {
  const [category, text] = [node.find("select"), node.find("textarea")];
  category.value = "other";
  category.fire("change");
  text.value = why;
  text.fire("input");
};

test("the preview shows what is signed, and signing echoes it back only after a reason", async () => {
  const page = waiverPage(serve);
  const node = page.waiverControl(failed, HEAD)!;
  await click(node, "Waive evidence");
  const shown = node.textContent;
  for (const part of [
    "acme/app: diff incomplete",
    "acme/app/pull/5",
    `Head ${HEAD.slice(0, 12)}`,
    "Patch wbdiff-v1:sha256:ffffffffffff…",
    "at most 7 days",
    "You started this run.",
    "Run ws_1",
  ])
    expect(shown).toContain(part);
  const sign = node.find("button", "Sign waiver");
  expect(sign.disabled).toBe(true);
  // A reason text alone is not enough: the person chooses the category too.
  expect(node.find("select").value).toBe("");
  node.find("textarea").value = "checked";
  node.find("textarea").fire("input");
  expect(sign.disabled).toBe(true);
  fill(node, "   ");
  expect(sign.disabled).toBe(true);
  fill(node, "checked by hand");
  expect(sign.disabled).toBe(false);
  expect(page.requests).toHaveLength(1);
  await click(node, "Sign waiver");
  expect(page.requests.map((r) => r.token)).toEqual(["tok", "tok"]);
  expect(page.requests[1]).toEqual({
    url: "api/runs/ws_1/waive-settlement",
    method: "POST",
    token: "tok",
    body: {
      reasonCategory: "other",
      why: "checked by hand",
      patchIdentity: terms.patchIdentity,
      sealId: "seal_1",
      unsettled: ["acme/app"],
      withdrawn: ["waiver_old"],
    },
  });
  expect(page.refreshes()).toBe(1);
});

test("a refusal shows its reason, drops the preview, and nothing retries", async () => {
  const page = waiverPage((sent) =>
    sent.method === "GET" ? serve(sent) : Response.json({ error: "the patch changed" }, { status: 409 }),
  );
  const node = page.waiverControl(failed, HEAD)!;
  await click(node, "Waive evidence");
  fill(node, "checked");
  await click(node, "Sign waiver");
  expect(node.textContent).toContain("Refused: the patch changed");
  expect(node.has("button", "Sign waiver")).toBe(false);
  expect(page.requests).toHaveLength(2);
  // The typed reason is still there for the next preview.
  await click(node, "Waive evidence");
  expect(node.find("textarea").value).toBe("checked");
});

test("a refresh keeps the panel; changed evidence drops the preview and keeps the text", async () => {
  const page = waiverPage(serve);
  const node = page.waiverControl(failed, HEAD)!;
  await click(node, "Waive evidence");
  fill(node, "checked");
  expect(page.waiverControl({ ...failed }, HEAD)).toBe(node);
  expect(page.waiverControl({ ...failed, runId: "ws_2" }, HEAD)).not.toBe(node);
  const moved = page.waiverControl(failed, "b".repeat(40))!;
  expect(moved).not.toBe(node);
  expect(moved.has("button", "Sign waiver")).toBe(false);
  expect(moved.textContent).toContain("The card's evidence changed");
  await click(moved, "Waive evidence");
  expect(moved.find("textarea").value).toBe("checked");
});

test("a late preview never applies to a card whose evidence changed", async () => {
  const late = Promise.withResolvers<Response>();
  const page = waiverPage(() => late.promise);
  const node = page.waiverControl(failed, HEAD)!;
  await click(node, "Waive evidence");
  const moved = page.waiverControl({ ...failed, unsettled: ["other"] }, HEAD)!;
  late.resolve(Response.json(terms));
  await settle();
  expect(moved.has("button", "Sign waiver")).toBe(false);
  // Nobody saw those terms, so the next change does not say they were replaced.
  const next = page.waiverControl({ ...failed, unsettled: ["third"] }, HEAD)!;
  expect(next.textContent).not.toContain("changed");
});

const waiver = {
  id: "waiver_1",
  signer: "prof_1",
  signerLogin: "ada",
  reasonCategory: "verified_out_of_band",
  expiresAt: Date.now() + 3_600_000,
  headSha: HEAD,
  ownRun: true,
  withdrawn: false,
};

test("a waived card says who, why and until when, and withdraws only after a confirm", async () => {
  const page = waiverPage(() => Response.json({}));
  const node = page.waiverControl({ ...failed, waiver }, HEAD)!;
  expect(node.className).toContain("waived");
  for (const part of ["not settled", "by ada: verified out of band", "waived by the person who started it", "until"])
    expect(node.textContent).toContain(part);
  expect(node.has("button", "Waive evidence")).toBe(false);
  await click(node, "Withdraw waiver");
  expect(page.requests).toHaveLength(0);
  await click(node, "Confirm withdrawal");
  expect(page.requests).toEqual([
    { url: "api/runs/ws_1/withdraw-waiver", method: "POST", token: "tok", body: { waiverId: "waiver_1" } },
  ]);
});

test("a waiver that no longer counts is labelled, and the run can be waived again", () => {
  const cases: [Partial<typeof waiver> & Record<string, unknown>, string][] = [
    [{ withdrawn: true }, "Waiver withdrawn"],
    [{ withdrawn: true, unverified: true }, "unverified"],
    [{ expiresAt: 1 }, "Waiver expired"],
    [{ replaced: true }, "no longer applies"],
  ];
  for (const [over, label] of cases) {
    const node = waiverPage(serve).waiverControl({ ...failed, waiver: { ...waiver, ...over } }, HEAD)!;
    expect(node.textContent).toContain(label);
    expect(node.className).not.toContain("waived");
    expect(node.has("button", "Waive evidence")).toBe(true);
  }
});

test("after the head moves, the card says so and offers a new waiver beside the withdrawal", async () => {
  const page = waiverPage(serve);
  const node = page.waiverControl({ ...failed, waiver }, "b".repeat(40))!;
  expect(node.textContent).toContain("Waiver for an earlier head, evidence not settled");
  expect(node.textContent).toContain("If the push changed the patch, waive again.");
  expect(node.textContent).not.toContain("Evidence waived,");
  expect(node.has("button", "Withdraw waiver")).toBe(true);
  await click(node, "Waive evidence");
  expect(node.has("button", "Sign waiver")).toBe(true);
});

test("only failed or impossible evidence offers a waiver, and a waived merge says who", () => {
  const page = waiverPage(serve);
  expect(page.waiverControl({ ...failed, state: "evidence_settled" })).toBeUndefined();
  expect(page.waiverControl({ ...failed, state: "not_applicable" })).toBeDefined();
  const merged = { round: 1, status: "merged", waiverId: "waiver_1" };
  expect(page.reviewLine(merged, waiver).textContent).toContain(
    "merged on waived evidence, by ada: verified out of band",
  );
  expect(page.reviewLine(merged).textContent).toContain("merged on waived evidence (waiver_1)");
  expect(page.reviewLine({ round: 1, status: "merged" }, waiver).textContent).not.toContain("waived");
});
