import { expect, test } from "bun:test";
import { gateVerdict } from "@/core/verdict/gate.ts";
import { facts, files, open, verdict } from "./verdict-facts.ts";

test("why a record no longer holds is kept beside the reason, for the card (#326)", () => {
  const live = facts().live;
  const why = (l: Partial<typeof live>) => gateVerdict(verdict(), facts({ live: { ...live, ...l } }), open).stale;
  expect(why({ files: [{ ...files[0]!, sha: "s2" }] })).toBe("the covered files changed since the review");
  expect(why({ baseTip: "moved" })).toBe("the base branch changes could not be read");
  const touched = { paths: ["src/core/board.ts"], cut: false };
  expect(why({ baseTip: "moved", baseChanges: touched })).toBe(
    "the base branch changed a covered file since the review",
  );
  const paths = ["src/core/board.ts", "src/other.ts"];
  const wide = facts({ paths, live: { ...live, paths, files: [...files, { path: "src/other.ts", sha: "s9" }] } });
  expect(gateVerdict(verdict(), wide, open).stale).toBe("the pull request changes a path the review did not cover");
  expect(why({ identity: "wbdiff-v1:sha256:other" })).toBe("the live state was read from a different patch");
  const none = gateVerdict(verdict({ patchIdentity: null }), facts({ patchIdentity: null }), open);
  expect(none.stale).toBe("the patch has no identity to compare");
  expect(gateVerdict(verdict(), facts(), open).stale).toBeUndefined();
});
