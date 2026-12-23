import { expect, test } from "bun:test";
import { BODY_MAX, changeBody, changeTitle, readDelivery, TITLE_MAX } from "@/host/deliver-text.ts";

/** live finds what GitHub would still act on. */
const live = /@[\w-]|#\d|GH-\d|github\.com|<|&#/i;
const hostile =
  "Closes #1, fixes: acme/other#2, resolves GH-3 and closes https://GitHub.com/acme/app/issues/4 cc @ada @acme/team &#64;eve <!-- x -->";

test("a model's title and description can neither notify nor close anything", () => {
  expect(changeTitle(hostile.replace("&#64;eve <!-- x -->", ""), "none")).not.toMatch(live);
  const body = changeBody(hostile, 7, "codex", "hr_1");
  expect(body.match(/#\d+/g)).toEqual(["#7"]);
  expect(body.split(/\(run hr_1\)\./)[1]).not.toMatch(live);
});

test("wboard's lines come first, where no unclosed code block takes them in", () => {
  expect(changeBody("```\ncode", 7, "codex", "hr_1")).toStartWith("Closes #7\n\n");
});

test.each(["[skip ci]", "[CI Skip]", "[no ci]", "[skip actions]", "[actions skip]", "skip-checks: true"])(
  "a model cannot turn the checks off with %s",
  (words) => {
    for (const made of [changeTitle(`Fix ${words}`, "none"), changeBody(`Text\n\n${words}`, 7, "codex", "hr_1")])
      expect(made.toLowerCase()).not.toContain(words.toLowerCase());
  },
);

test("the title is one short line, and a missing one gets the fallback", () => {
  expect(changeTitle(" a\n\tb\u202e ", "none")).toBe("a b");
  expect(changeTitle("x".repeat(500), "none")).toHaveLength(TITLE_MAX);
  expect(changeTitle(" ", "none")).toBe("none");
  expect(changeBody("y".repeat(BODY_MAX * 2), 7, "codex", "hr_1").length).toBeLessThan(BODY_MAX + 100);
});

test("the last marker decides whether there is anything to deliver", () => {
  expect(readDelivery("did it\nWBOARD: DELIVER\nTITLE: A title\n\nWhy.\nMore.")).toEqual({
    title: "A title",
    description: "Why.\nMore.",
  });
  expect(readDelivery("WBOARD: DELIVER\nTITLE: x\nWBOARD: BLOCKED a person")).toBeUndefined();
  expect(readDelivery("WBOARD: DONE https://github.com/a/b/pull/1")).toBeUndefined();
});
