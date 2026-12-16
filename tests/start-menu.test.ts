import { expect, test } from "bun:test";
import { PAGE as page } from "@/web/assets.ts";

// The page's script is plain browser code, so the Start menu's logic is read out of it between its markers.
const source = /\/\/ startOptionsStart\n([\s\S]*?)\/\/ startOptionsEnd/.exec(page)?.[1] ?? "";
interface Plan {
  backend: string;
  model: string | null;
  payLabel: string | null;
  asks: boolean;
  ready: boolean;
  fix?: string;
  note?: string;
}
interface Option {
  value: string;
  text: string;
}
const { startOptions, startNote } = new Function(`${source}; return { startOptions, startNote };`)() as {
  startOptions(
    runners: { id: string; machine: string; harnesses: string[] }[],
    plan?: Plan,
  ): { options: Option[]; selected?: string };
  startNote(plan?: Plan): string;
};

const runners = [
  { id: "local", machine: "laptop", harnesses: ["claude"] },
  { id: "cloud", machine: "cloud", harnesses: ["claude-opus-5-5", "claude-sonnet-5-5"] },
];
const plan = (over: Partial<Plan> = {}): Plan => ({
  backend: "Claude Managed Agents",
  model: "claude-sonnet-5-5",
  payLabel: "the org's key pays",
  asks: false,
  ready: true,
  ...over,
});

test("Start preselects the model the plan names, so what Settings says is what launches", () => {
  const { options, selected } = startOptions(runners, plan());
  expect(options[1]?.value).toBe("cloud|claude-opus-5-5");
  expect(selected).toBe("cloud|claude-sonnet-5-5");
  // A model that is not offered, or no plan, leaves the menu's own first option.
  expect(startOptions(runners, plan({ model: "claude-gone" })).selected).toBeUndefined();
  expect(startOptions(runners).selected).toBeUndefined();
});

test("a cloud option names who will actually pay, and local options name no payer", () => {
  const texts = (over?: Partial<Plan>) => startOptions(runners, plan(over)).options.map((option) => option.text);
  expect(texts()).toEqual([
    "laptop · claude",
    "cloud · claude-opus-5-5 · the org's key pays",
    "cloud · claude-sonnet-5-5 · the org's key pays",
  ]);
  const asking = texts({ payLabel: "asks first, then the org's key pays", asks: true });
  expect(asking[1]).toBe("cloud · claude-opus-5-5 · asks first, then the org's key pays");
  expect(asking.join()).not.toContain("your own key");
  expect(startOptions(runners).options[1]?.text).toBe("cloud · claude-opus-5-5");
});

test("the one note above the board says what to fix, or why Start asks first", () => {
  expect(startNote(plan())).toBe("");
  expect(startNote()).toBe("");
  expect(startNote(plan({ ready: false, fix: "Set ANTHROPIC_API_KEY." }))).toBe("Cloud: Set ANTHROPIC_API_KEY.");
  expect(startNote(plan({ asks: true, note: "Your own key cannot pay." }))).toBe("Cloud: Your own key cannot pay.");
});
