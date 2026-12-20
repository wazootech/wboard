import { expect, test } from "bun:test";
import { PAGE as page } from "@/web/assets.ts";

// The page's script is plain browser code, so the pick logic is read out of it between its markers.
const source = /\/\/ startPicksStart\n([\s\S]*?)\/\/ startPicksEnd/.exec(page)?.[1] ?? "";

/** Pick is what one card's Start control holds: the host choice and the role. */
interface Pick {
  choice: string;
  role: string;
  /** gone names a picked role the factory no longer has. */
  gone?: string;
}

const { pickFor, settleRole } = new Function(`${source}; return { pickFor, settleRole };`)() as {
  pickFor(picks: Map<string, Pick>, task: string): Pick;
  settleRole(pick: Pick, names: string[] | undefined): void;
};

test("a picked role and host choice outlive the card, so a refresh does not lose them", () => {
  const picks = new Map<string, Pick>();
  Object.assign(pickFor(picks, "acme/app#7"), { choice: "m1|claude", role: "coder" });
  // A re-render builds a new card, which reads the same pick back.
  expect(pickFor(picks, "acme/app#7")).toEqual({ choice: "m1|claude", role: "coder" });
  expect(pickFor(picks, "acme/app#8")).toEqual({ choice: "", role: "" });
});

test("the page restores the pick before the role list loads, and shares one role read per repository", () => {
  expect(page).toContain("if (pick.role) {");
  expect(page).toContain("roleLists.get(repo)");
});

test("a picked role the factory no longer has is dropped and named, so Start cannot send it", () => {
  for (const names of [["reviewer"], []]) {
    const pick: Pick = { choice: "m1|claude", role: "coder" };
    settleRole(pick, names);
    expect(pick).toEqual({ choice: "m1|claude", role: "", gone: "coder" });
  }
});

test("a picked role stays when the list still has it, or when the list failed to load", () => {
  for (const names of [["coder", "reviewer"], undefined]) {
    const pick: Pick = { choice: "m1|claude", role: "coder" };
    settleRole(pick, names);
    expect(pick).toEqual({ choice: "m1|claude", role: "coder" });
  }
});
