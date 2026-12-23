import { describe, expect, test } from "bun:test";
import { readReviewer, type ReviewRecord } from "@/backend/review-policy/record.ts";
import { doubt, TEXT_MAX, tooLong } from "@/backend/review-policy/severity.ts";
import { BLOCKERS_ZERO, MERGE_LINE, readVerdict, refusalOf } from "@/backend/review-policy/verdict.ts";

const merge = (findings: string) => `${findings}\n${BLOCKERS_ZERO}\n${MERGE_LINE}`;

describe("doubted lines (#170)", () => {
  test("a severity word in another alphabet, with ø, in small capitals or split by markup", () => {
    for (const line of [
      // Cyrillic and Greek letters only.
      "\u043c\u0430\u0458\u043e\u0433: drops the check",
      "\u0441\u0433\u0456\u0442\u0456\u0441\u0430\u04cf",
      "bl\u00f8cker: drops the check",
      "\u0299\u029f\u1d0f\u1d04\u1d0b\u1d07\u0280",
      "bl**\u043e**cker: drops the check",
      "bl**o**cker: drops the check",
      "cri<b></b>tical",
      "ma<!-- x -->jor",
      "`blo`cking",
      "blockin\u0261 change",
    ])
      expect(doubt(line)).toBeDefined();
  });

  test("Armenian and Cherokee letters mixed into a Latin word are doubted", () => {
    for (const line of ["ab\u0584c", "ab\u13c6c"]) expect(doubt(line)).toBe("a look-alike or split word");
  });

  test("markup never hides a word the line shows as written", () => {
    expect(doubt("<blocker>")).toBe("a severity word");
    expect(doubt("do_not_merge")).toBe("a severity word");
  });

  test("ordinary text in another language or with markup passes", () => {
    for (const line of [
      "\u041f\u0440\u043e\u0432\u0435\u0440\u044c\u0442\u0435 \u043c\u0430\u0439\u043e\u0440\u0430 \u0438 \u0441\u0435\u0432\u0435\u0440",
      "\u039a\u03b1\u03bb\u03ae **\u03b1\u03bb\u03bb\u03b1\u03b3\u03ae**",
      "zg\u0142oszenie, \u00f8l, stra\u00dfe, ti\u1ebfng Vi\u1ec7t",
      "- nit: `max_\u03bc` in **src/a_b.ts** takes 5 \u00b5s",
    ])
      expect(doubt(line)).toBeUndefined();
  });
});

describe("a review too long to check (#170)", () => {
  const marks = "a" + "\u0301\u0316".repeat(50_000);

  test("is not normalized or read in part, and says why", () => {
    for (const long of [
      marks,
      "a" + "\uff9e\u0301".repeat(20),
      "a" + "\u0301\u200d".repeat(40),
      "x".repeat(TEXT_MAX),
    ]) {
      const text = merge(long);
      expect(tooLong(text)).toBe(true);
      expect(readVerdict(text)).toBeUndefined();
      expect(readVerdict(`${long}\nWBOARD: REVIEW ITERATE x`)).toBeUndefined();
      expect(refusalOf(text)).toBe("review refused: too long to check safely; read it yourself");
    }
  });

  test("a long review and ordinary accents are within the limit", () => {
    expect(tooLong("x".repeat(TEXT_MAX))).toBe(false);
    expect(tooLong(`a${"\u0301".repeat(30)}`)).toBe(false);
  });
});

describe("why a MERGE was refused (#170)", () => {
  test("names the doubt and the line, never the text", () => {
    expect(refusalOf(merge("ok\n\nbl\u043ecker: secret"))).toBe(
      "review refused: MERGE with a look-alike or split word on line 3",
    );
    expect(refusalOf(merge("major: x"))).toBe("review refused: MERGE with a severity word on line 1");
  });

  test("is silent for a message refused for something else, or not refused", () => {
    for (const text of [
      merge("fine"),
      "major: x",
      `major: x\nBLOCKERS: 1\n${MERGE_LINE}`,
      "major: x\nBLOCKERS: 1\nWBOARD: REVIEW ITERATE x",
      `major: x\n${merge(MERGE_LINE)}`,
    ])
      expect(refusalOf(text)).toBeUndefined();
  });

  test("reaches the failed review in place of the missing verdict line", () => {
    const reason = refusalOf(merge("major: x")) as string;
    const review = { pullRequest: "o/r#1", round: 1 } as ReviewRecord;
    expect(readReviewer(review, { state: "idle", reason }).move).toMatchObject({ state: "failed", reason });
  });
});
