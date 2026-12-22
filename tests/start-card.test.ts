import { expect, test } from "bun:test";
import { type Card, type Reply, startPage } from "./fixtures/start-card.ts";

const listed = (...roles: string[]): Reply => ({ status: 200, body: { roles } });
const failed: Reply = { status: 502, body: { error: "Could not read this factory's roles.", roles: [] } };

const pickRole = (card: Card, role: string) => {
  card.role.value = role;
  card.role.fire("change");
};

test("a picked role outlives a refresh, and Start sends it", async () => {
  const page = startPage(listed("coder", "writer"));
  pickRole(await page.render(), "writer");
  const card = await page.render();
  card.button.fire("click");
  expect([card.role.value, card.role.hidden]).toEqual(["writer", false]);
  expect(page.sent).toEqual(["writer"]);
  // Both renders used one read of the repository's roles.
  expect(page.reads()).toBe(1);
});

test("a failed read keeps the picked role, in view, and says why", async () => {
  for (const broken of [failed, { status: 500, body: {} }]) {
    const page = startPage(listed("coder"), broken);
    pickRole(await page.render(), "coder");
    // Another page's load of the same pick: the first list has expired.
    const realNow = Date.now;
    Date.now = () => realNow() + 61_000;
    try {
      for (const card of [await page.render(), await page.render()]) {
        card.button.fire("click");
        expect([card.role.value, card.role.hidden]).toEqual(["coder", false]);
        expect(card.message.textContent).toBe(broken === failed ? "Could not read this factory's roles." : "");
      }
    } finally {
      Date.now = realNow;
    }
    expect(page.sent).toEqual(["coder", "coder"]);
  }
});

test("a failed read is not remembered, so the next refresh reads again", async () => {
  const page = startPage(failed, listed("coder"));
  const first = await page.render();
  expect([first.role.hidden, first.message.textContent]).toEqual([true, "Could not read this factory's roles."]);
  const second = await page.render();
  expect([second.role.hidden, second.message.textContent]).toEqual([false, ""]);
  expect(page.reads()).toBe(2);
});

test("a role the factory dropped is named and not sent", async () => {
  const page = startPage(listed("coder"), listed("writer"), listed());
  pickRole(await page.render(), "coder");
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 61_000;
    const card = await page.render();
    card.button.fire("click");
    expect(card.message.textContent).toBe("Role coder is no longer in the factory; pick another");
    expect(page.sent).toEqual([""]);
    // With the last role gone there is nothing to pick, so the message goes.
    Date.now = () => realNow() + 122_000;
    const empty = await page.render();
    expect([empty.role.hidden, empty.message.textContent]).toEqual([true, ""]);
  } finally {
    Date.now = realNow;
  }
});

const pickHost = (card: Card, choice: string) => {
  card.host.value = choice;
  card.host.fire("change");
};

test("cloud shows no role menu and sends no role, and the pick waits for a host", async () => {
  const page = startPage(listed("coder"));
  const card = await page.render();
  pickRole(card, "coder");
  pickHost(card, "cloud|m");
  expect(card.role.hidden).toBe(true);
  card.button.fire("click");
  // A refresh keeps the cloud choice, so the menu stays hidden once the roles load.
  const next = await page.render();
  expect([next.host.value, next.role.hidden]).toEqual(["cloud|m", true]);
  next.button.fire("click");
  pickHost(next, "m1|claude-code");
  expect([next.role.value, next.role.hidden]).toEqual(["coder", false]);
  next.button.fire("click");
  expect(page.sent).toEqual(["", "", "coder"]);
});

test("cloud hides the note about roles too", async () => {
  const page = startPage(failed);
  const card = await page.render();
  pickHost(card, "cloud|m");
  expect(card.message.hidden).toBe(true);
  pickHost(card, "m1|claude-code");
  expect(card.message.hidden).toBe(false);
});

test("a changed choice drops the offer of new terms made for the last one", async () => {
  const page = startPage(listed("coder"));
  const card = await page.render();
  card.button.dataset.supersede = "1";
  card.button.textContent = "Start with new terms";
  pickHost(card, "cloud|m");
  expect(card.button.dataset.supersede).toBeUndefined();
  expect(card.button.textContent).toBe("Start");
  // A click in flight keeps its button as it is.
  card.button.disabled = true;
  card.button.textContent = "Starting…";
  pickHost(card, "m1|claude-code");
  expect(card.button.textContent).toBe("Starting…");
});
