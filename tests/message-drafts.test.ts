import { expect, test } from "bun:test";
import { PAGE as page } from "@/web/assets.ts";

// The page's script is plain browser code, so the message drafts' logic is read out of it between its markers.
const source = /\/\/ messageDraftsStart\n([\s\S]*?)\/\/ messageDraftsEnd/.exec(page)?.[1] ?? "";

/** Draft is one card's message draft, which outlives the card across re-renders. */
interface Draft {
  text: string;
  key: string;
  status: string;
  sending: boolean;
}

/** Sent is what one send carried: the draft's text then, the trimmed body, and its idempotency key. */
interface Sent {
  text: string;
  body: string;
  key: string;
}

type Drafts = Map<string, Draft>;

const { draftFor, editDraft, startSend, settleSend } = new Function(
  `${source}; return { draftFor, editDraft, startSend, settleSend };`,
)() as {
  draftFor(drafts: Drafts, task: string): Draft;
  editDraft(drafts: Drafts, task: string, text: string): Draft;
  startSend(drafts: Drafts, task: string, newKey: () => string): Sent | undefined;
  settleSend(drafts: Drafts, task: string, sent: Sent, ok: boolean, status: string): void;
};

const keys = () => {
  let n = 0;
  return () => `key-${++n}`;
};

test("a draft is kept by task, so a rebuilt card reads back its text and status", () => {
  const drafts: Drafts = new Map();
  editDraft(drafts, "acme/app#7", "half a thou");
  expect(draftFor(drafts, "acme/app#7")).toMatchObject({ text: "half a thou", status: "" });
  expect(draftFor(drafts, "acme/app#8").text).toBe("");
});

test("a send keeps its key for retries, and a failure keeps the text and says why", () => {
  const drafts: Drafts = new Map();
  const newKey = keys();
  editDraft(drafts, "t", "  stop  ");
  const sent = startSend(drafts, "t", newKey)!;
  expect(sent).toEqual({ text: "  stop  ", body: "stop", key: "key-1" });
  expect(startSend(drafts, "t", newKey)).toBeUndefined();
  settleSend(drafts, "t", sent, false, "Failed: 502");
  expect(draftFor(drafts, "t")).toMatchObject({ text: "  stop  ", status: "Failed: 502", sending: false });
  expect(startSend(drafts, "t", newKey)?.key).toBe("key-1");
});

test("success clears the draft, unless it was edited while sending; an edit takes a new key", () => {
  const drafts: Drafts = new Map();
  const newKey = keys();
  editDraft(drafts, "t", "one");
  settleSend(drafts, "t", startSend(drafts, "t", newKey)!, true, "Sent");
  expect(draftFor(drafts, "t")).toMatchObject({ text: "", key: "", status: "Sent" });
  editDraft(drafts, "t", "two");
  const sent = startSend(drafts, "t", newKey)!;
  editDraft(drafts, "t", "two, and more");
  settleSend(drafts, "t", sent, true, "Sent");
  expect(draftFor(drafts, "t")).toMatchObject({ text: "two, and more", status: "" });
  expect(startSend(drafts, "t", newKey)?.key).toBe("key-3");
});

test("a failure on a draft edited while sending still says why", () => {
  const drafts: Drafts = new Map();
  editDraft(drafts, "t", "one");
  const sent = startSend(drafts, "t", keys())!;
  editDraft(drafts, "t", "one more");
  settleSend(drafts, "t", sent, false, "Failed: 502");
  expect(draftFor(drafts, "t")).toMatchObject({ text: "one more", status: "Failed: 502" });
});

test("an empty draft sends nothing", () => {
  expect(startSend(new Map(), "t", keys())).toBeUndefined();
});
