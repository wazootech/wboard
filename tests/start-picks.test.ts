import { expect, test } from "bun:test";
import { PAGE as page } from "@/web/assets.ts";

// The page's script is plain browser code, so the pick logic is read out of it between its markers.
const source = /\/\/ startPicksStart\n([\s\S]*?)\/\/ startPicksEnd/.exec(page)?.[1] ?? "";

/** Pick is what one card's Start control holds: the host choice and the role. */
interface Pick {
  choice: string;
  role: string;
}

const { pickFor } = new Function(`${source}; return { pickFor };`)() as {
  pickFor(picks: Map<string, Pick>, task: string): Pick;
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
