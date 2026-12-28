import { PAGE as page } from "@/web/assets.ts";
import { type Focus, Node } from "./waiver-dom.ts";

// The page's script is plain browser code, so the waiver panel, the card and the board's render run here over a small
// stand-in for the DOM.
const cut = (pattern: RegExp): string => {
  const found = pattern.exec(page.replaceAll("\r\n", "\n"))?.[0];
  if (!found) throw new Error(`the page no longer has ${pattern}`);
  return found;
};
const SOURCE = [
  cut(/const el = \(tag[\s\S]*?\n {6}\};\n/),
  cut(/const out = \(href, text\)[^\n]*\n/),
  cut(/let composing = false;\n {6}let deferred;\n/),
  cut(/const REVIEW_TEXT = \{[\s\S]*?\n {6}\};\n/),
  cut(/\/\/ waiverStart\n[\s\S]*?\/\/ waiverEnd/),
  cut(/\/\/ overrideStart\n[\s\S]*?\/\/ overrideEnd/),
  cut(/\/\/ stopStart\n[\s\S]*?\/\/ stopEnd/),
  cut(/\/\/ offBoardStart\n[\s\S]*?\/\/ offBoardEnd/),
  cut(/function reviewLine[\s\S]*?\n {6}\}\n/),
  cut(/function reviewMeta[\s\S]*?\n {6}\}\n/),
  cut(/const boundLines = [^\n]*\n/),
  cut(/function boundLine[\s\S]*?\n {6}\}\n/),
  cut(/function card\(\{[\s\S]*?\n {6}\}\n/),
  cut(/function render\(columns, done, offBoard\)[\s\S]*?\n {6}\}\n/),
].join("\n");

const LINES = [
  cut(/const dollars = [^\n]*\n/),
  cut(/const thousands = [^\n]*\n/),
  cut(/const spendLine = [\s\S]*?\.join\(" · "\);\n/),
  cut(/function spend\(card\) \{[\s\S]*?\n {6}\}\n/),
  cut(/function evidenceControl[\s\S]*?\n {6}\}\n/),
].join("\n");

/** Sent is one request the panel made. */
export interface Sent {
  url: string;
  method: string;
  token?: string;
  body?: Record<string, unknown>;
}

/** WaiverPage is the page's waiver code as a test drives it. */
export interface WaiverPage {
  waiverControl(evidence: object, head?: string): Node | undefined;
  reviewLine(review: object, waiver?: object): Node;
  card(shown: object): Node;
  render(columns: object[], done?: boolean, offBoard?: object[]): void;
  overrideControl(review: object, head?: string): Node | undefined;
  composing(): boolean;
}

/** waiverPage loads the page; `answer` replies to each request, and `signOut` is empty on a local board. */
export function waiverPage(
  answer: (sent: Sent) => Response | Promise<Response>,
  signOut = "/signout",
  /** lines also draws the card's spend and evidence, which most tests leave out. */
  lines = false,
) {
  const requests: Sent[] = [];
  const rendered: object[][] = [];
  const focus: Focus = {};
  const board = new Node("main", focus);
  const section = new Node("section", focus, true);
  let refreshes = 0;
  let dropped = 0;
  const made = {} as WaiverPage;
  const composers = new Map<string, { input: Node }>();
  const nothing = () => undefined;
  /** scroll is how far down the reader is. */
  const scroll = { y: 0 };
  const globals = {
    window: {
      scrollX: 0,
      get scrollY() {
        return scroll.y;
      },
      scrollTo: (_x: number, y: number) => void (scroll.y = y),
    },
    document: {
      createElement: (tag: string) => new Node(tag, focus),
      getElementById: (id: string) => (id === "off-board" ? section : board),
      querySelectorAll: (selector: string) => [board, section].flatMap((root) => root.querySelectorAll(selector)),
      get activeElement() {
        return focus.node;
      },
    },
    fetch: async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
      const token = init.headers["x-wboard-token"];
      const sent = { url, method: init.method, token, ...(init.body && { body: JSON.parse(init.body) }) };
      requests.push(sent);
      return answer(sent);
    },
    token: "tok",
    signOut,
    soon: () => void refreshes++,
    ROLES: {},
    role: () => "quiet",
    mark: nothing,
    metaLine: nothing,
    people: nothing,
    sessions: nothing,
    spend: nothing,
    evidenceControl: nothing,
    legacyLine: nothing,
    startControl: nothing,
    dropStarts: () => void dropped++,
    // A card held by someone has a message box, registered for render to hand focus back to.
    messageControl: (task: { id: string }) => {
      const input = new Node("input", focus);
      input.dataset.messageTask = task.id;
      composers.set(task.id, { input });
      return input;
    },
    composers,
    who: () => "bea",
    live: nothing,
    payer: nothing,
    showSpend: nothing,
    // A column here is just its cards, drawn by the page's own card().
    columnSection: (column: { cards: object[] }) => {
      rendered.push(column.cards);
      // As in a browser, moving kept panels out of the shown page shortens it, and the reader is moved up.
      scroll.y = 0;
      const section = new Node("section", focus);
      section.append(...column.cards.map((shown) => made.card(shown)));
      return section;
    },
  };
  const source = `${SOURCE}\n${lines ? LINES : ""}\nreturn { waiverControl, overrideControl, stopControl, reviewLine, card, render, composing: () => composing };`;
  Object.assign(made, new Function(...Object.keys(globals), source)(...Object.values(globals)));
  return {
    ...made,
    requests,
    rendered,
    focus,
    scroll,
    board,
    section,
    refreshes: () => refreshes,
    dropped: () => dropped,
  };
}
