import { describe, expect, test } from "bun:test";
import { SCRIPT } from "@/hosted/backfill-links-page.ts";

/** page runs the page's script over a fake document with two links, the second flagged and off. */
function page(answer: () => Promise<Response>) {
  const element = () => ({ textContent: "", innerHTML: "", hidden: true, dataset: {} as Record<string, string> });
  const ids: Record<string, ReturnType<typeof element>> = {
    result: element(),
    summary: element(),
    confirm: element(),
    stored: element(),
    approve: element(),
  };
  ids.stored!.dataset.token = "t";
  Object.assign(ids.approve!.dataset, { cutoff: '{"at":5,"rows":{}}', digest: "d", until: "2026-01-01 00:00" });
  const boxes = [
    { value: "a/clean", checked: true, dataset: {} as Record<string, string> },
    { value: "a/flagged", checked: false, dataset: { flagged: "1" } as Record<string, string> },
  ];
  const on: Record<string, (event: unknown) => unknown> = {};
  const document = {
    getElementById: (id: string) => ids[id],
    querySelectorAll: () => boxes,
    addEventListener: (type: string, handler: (event: unknown) => unknown) => void (on[type] = handler),
  };
  const sent: { path: string; token: string; body: unknown }[] = [];
  const fetch = async (path: string, init: { headers: Record<string, string>; body: string }) => {
    sent.push({ path, token: init.headers["x-wboard-token"]!, body: JSON.parse(init.body) });
    return answer();
  };
  new Function("document", "fetch", SCRIPT)(document, fetch);
  const click = (id: string, dataset = {}) => on.click!({ target: { id, dataset, disabled: false } });
  return { ids, boxes, sent, click, change: () => on.change!({}) };
}

describe("the approval page's script (#250)", () => {
  test("the first click only says what would be stored; the second sends the cutoff, digest and names", async () => {
    const p = page(async () => Response.json({ message: "Stored. New links: 2.", links: "<h2>x</h2>" }));
    p.boxes[1]!.checked = true;
    await p.click("review");
    expect(p.sent).toEqual([]);
    expect(p.ids.confirm!.hidden).toBe(false);
    expect(p.ids.summary!.textContent).toBe(
      "Links to store: 2. Flagged among them: a/flagged. They cover only records up to 2026-01-01 00:00 (UTC).",
    );
    p.change();
    expect(p.ids.confirm!.hidden).toBe(true);
    await p.click("store");
    const body = { cutoff: { at: 5, rows: {} }, digest: "d", names: ["a/clean", "a/flagged"] };
    expect(p.sent).toEqual([{ path: "api/backfill/approve", token: "t", body }]);
    expect([p.ids.result!.textContent, p.ids.stored!.innerHTML]).toEqual(["Stored. New links: 2.", "<h2>x</h2>"]);
  });

  test("nothing ticked offers no second click, and a lost answer says to press again", async () => {
    const p = page(async () => {
      throw new Error("offline");
    });
    p.boxes[0]!.checked = false;
    await p.click("review");
    expect([p.ids.confirm!.hidden, p.ids.result!.textContent]).toEqual([true, "Nothing is selected."]);
    await p.click("", { withdraw: "3" });
    expect(p.sent).toEqual([{ path: "api/backfill/withdraw", token: "t", body: { id: 3 } }]);
    expect(p.ids.result!.textContent).toBe("No answer. Press again: doing it twice changes nothing.");
  });
});
