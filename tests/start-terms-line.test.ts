import { expect, test } from "bun:test";
import { PAGE as page } from "@/web/assets.ts";

// The page's script is plain browser code, so the terms line and cache are read out of it between their markers.
const source = /\/\/ startTermsStart\n([\s\S]*?)\/\/ startTermsEnd/.exec(page)?.[1] ?? "";

/** Shown is what `/api/start-terms` answers, cut to the fields the page reads. */
interface Shown {
  terms?: {
    workItem: string;
    payer: { value: { payer: string; approval?: { at: number } } };
    expiresAt: { value: number };
    budgetCeilingCents: { value: number };
    maxWriteRuns: { value: number };
    model: { value: { chosen: string } };
  };
  termsHash?: string;
  labels?: { bits: string; payer: string };
  fix?: string;
  error?: string;
  payer?: string;
}
interface Cache {
  load(task: string, choice: string, payer?: string, supersedes?: string): Promise<Shown>;
}
const { termsLine, sameButTime, makeTermsCache } = new Function(
  `${source}; return { termsLine, sameButTime, makeTermsCache };`,
)() as {
  termsLine(shown: Shown, now?: number): string;
  sameButTime(a: Shown, b: Shown): boolean;
  makeTermsCache(fetchTerms: (task: string, choice: string, payer?: string) => Promise<Shown>): Cache;
};

const HOUR = 3_600_000;
const shown = (over: { expiresAt?: number; payer?: string; label?: string; at?: number } = {}): Shown => ({
  terms: {
    workItem: "acme/api#12",
    payer: { value: { payer: over.payer ?? "org", ...(over.at === undefined ? {} : { approval: { at: over.at } }) } },
    expiresAt: { value: over.expiresAt ?? 24 * HOUR },
    budgetCeilingCents: { value: 500 },
    maxWriteRuns: { value: 3 },
    model: { value: { chosen: "claude-sonnet-5-5" } },
  },
  termsHash: "hash",
  labels: { bits: "supervised", payer: over.label ?? "the org pays" },
});

test("the line says what each figure measures", () => {
  expect(termsLine(shown(), 0)).toBe(
    "acme/api#12 · the org pays · up to $5.00 · expires in 24h · 3 write runs · supervised",
  );
});

test("a reply without terms says what to fix, or that none came", () => {
  expect(termsLine({ fix: "connect a key" })).toBe("Cannot start: connect a key");
  expect(termsLine({ error: "no such host" })).toBe("no such host");
  expect(termsLine({})).toBe("Terms unavailable");
});

test("only the hour rolling over is the same terms", () => {
  expect(sameButTime(shown(), shown({ expiresAt: 25 * HOUR }))).toBe(true);
  expect(
    sameButTime(shown({ payer: "personal", at: 0 }), shown({ payer: "personal", at: HOUR, expiresAt: 25 * HOUR })),
  ).toBe(true);
  expect(sameButTime(shown(), shown({ payer: "personal" }))).toBe(false);
  // A board left open for hours: the new expiry is not the one the card showed, so it is never silently granted.
  expect(sameButTime(shown(), shown({ expiresAt: 29 * HOUR }))).toBe(false);
  expect(sameButTime(shown({ payer: "personal", at: 0 }), shown({ payer: "personal", at: 5 * HOUR }))).toBe(false);
  expect(sameButTime(shown(), shown({ expiresAt: 23 * HOUR }))).toBe(false);
  expect(sameButTime(shown(), {})).toBe(false);
});

test("a continuation shows the definition, or that it is not stamped", () => {
  const continues = { delegation: "dlg_1", writeRuns: 1, max: 3 };
  const base = shown();
  const stamped = { ...base, continues, terms: { ...base.terms!, definitionHash: `3fa9c2${"a".repeat(58)}` } };
  expect(termsLine(stamped as Shown, 0)).toContain("definition 3fa9c2…");
  expect(termsLine({ ...base, continues } as Shown, 0)).toContain("not stamped (granted before #194)");
  expect(termsLine(base, 0)).not.toContain("stamped");
});

test("a changed payer shows the new payer's label, not the old one", () => {
  const next = shown({ payer: "personal", label: "you pay: the org is out of budget" });
  expect(termsLine(next, 0)).toContain("you pay: the org is out of budget");
  expect(termsLine(next, 0)).not.toContain("the org pays");
});

test("a failed look is not kept: the next one asks again", async () => {
  let calls = 0;
  const cache = makeTermsCache(async () => (++calls === 1 ? {} : shown()));
  expect((await cache.load("t", "cloud|m")).termsHash).toBeUndefined();
  expect((await cache.load("t", "cloud|m")).termsHash).toBe("hash");
  expect(calls).toBe(2);
  await cache.load("t", "cloud|m");
  expect(calls).toBe(2);
});

test("a fix is not kept, and looks in flight are shared", async () => {
  let calls = 0;
  const cache = makeTermsCache(async () => (++calls === 1 ? { fix: "connect a key" } : shown()));
  expect((await cache.load("t", "cloud|m")).fix).toBe("connect a key");
  const [a, b] = await Promise.all([cache.load("t", "cloud|m"), cache.load("t", "cloud|m")]);
  expect(a).toBe(b);
  expect(calls).toBe(2);
});

test("an entry read in an earlier hour is asked for again", async () => {
  let calls = 0;
  let now = 0;
  type Make = (fetchTerms: () => Promise<Shown>, clock: () => number) => Cache;
  const cache = (makeTermsCache as unknown as Make)(
    async () => {
      calls++;
      return shown();
    },
    () => now,
  );
  await cache.load("t", "cloud|m");
  now = HOUR - 1;
  await cache.load("t", "cloud|m");
  expect(calls).toBe(1);
  now = 5 * HOUR;
  await cache.load("t", "cloud|m");
  expect(calls).toBe(2);
});

test("a named payer asks fresh", async () => {
  const asked: (string | undefined)[] = [];
  const cache = makeTermsCache(async (_task, _choice, payer) => {
    asked.push(payer);
    return shown();
  });
  await cache.load("t", "cloud|m");
  expect((await cache.load("t", "cloud|m", "personal")).payer).toBe("personal");
  expect(asked).toEqual([undefined, "personal"]);
});

test("new terms name the delegation they replace", () => {
  expect(termsLine({ ...shown(), supersedes: "dlg_1" } as Shown, 0)).toStartWith("Replaces dlg_1 · acme/api#12");
  expect(termsLine(shown(), 0)).not.toContain("Replaces");
});

test("a refused look for new terms drops the kept entry, so the next look asks again", async () => {
  const replies = [shown(), { fix: "that delegation ended" }, shown({ label: "you pay" })];
  const cache = makeTermsCache(async () => replies.shift()!);
  await cache.load("t", "cloud|m");
  expect((await cache.load("t", "cloud|m", undefined, "dlg_1")).fix).toBe("that delegation ended");
  expect((await cache.load("t", "cloud|m")).labels?.payer).toBe("you pay");
});

test("what a click ends is listed one by one, in place of the single name", () => {
  const ends = [
    { delegation: "dlg_a", workItem: "acme/app#7" },
    { delegation: "dlg_b", workItem: "acme/app#7" },
  ];
  const line = termsLine({ ...shown(), supersedes: "dlg_a", ends } as Shown, 0);
  expect(line.startsWith("Ends dlg_a on acme/app#7 · Ends dlg_b on acme/app#7 · ")).toBe(true);
  expect(line).not.toContain("Replaces");
});
