import { PAGE as page } from "@/web/assets.ts";

// The page's script is plain browser code, so the waiver panel runs here over a small stand-in for the DOM.
const cut = (pattern: RegExp): string => {
  const found = pattern.exec(page.replaceAll("\r\n", "\n"))?.[0];
  if (!found) throw new Error(`the page no longer has ${pattern}`);
  return found;
};
const SOURCE = [
  cut(/const el = \(tag[\s\S]*?\n {6}\};\n/),
  cut(/const out = \(href, text\)[^\n]*\n/),
  cut(/const REVIEW_TEXT = \{[\s\S]*?\n {6}\};\n/),
  cut(/\/\/ waiverStart\n[\s\S]*?\/\/ waiverEnd/),
  cut(/function reviewLine[\s\S]*?\n {6}\}\n/),
].join("\n");

/** Node is a fake element: only what the waiver panel uses. */
export class Node {
  children: (Node | string)[] = [];
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  className = "";
  value = "";
  disabled = false;
  private own = "";
  private readonly listeners = new Map<string, () => void>();
  constructor(
    readonly tag: string,
    private readonly focused: { node?: Node },
  ) {}
  get textContent(): string {
    return this.own || this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("\n");
  }
  set textContent(text: string) {
    this.own = text;
  }
  append(...children: (Node | string)[]): void {
    this.children.push(...children);
  }
  replaceChildren(...children: (Node | string)[]): void {
    this.children = children;
  }
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  addEventListener(event: string, listener: () => void): void {
    this.listeners.set(event, listener);
  }
  fire(event: string): void {
    this.listeners.get(event)?.();
  }
  focus(): void {
    this.focused.node = this;
  }
  /** all lists this node and every node under it. */
  all(): Node[] {
    return [this, ...this.children.flatMap((c) => (typeof c === "string" ? [] : c.all()))];
  }
  /** find is the first node of a tag, or a button by its text. */
  find(tag: string, text?: string): Node {
    const found = this.all().find((n) => n.tag === tag && (text === undefined || n.textContent === text));
    if (!found) throw new Error(`no ${tag} ${text ?? ""} in:\n${this.textContent}`);
    return found;
  }
  has(tag: string, text?: string): boolean {
    return this.all().some((n) => n.tag === tag && (text === undefined || n.textContent === text));
  }
}

/** Sent is one request the panel made. */
export interface Sent {
  url: string;
  method: string;
  body?: Record<string, unknown>;
}

/** waiverPage loads the panel; `answer` replies to each request. */
export function waiverPage(answer: (sent: Sent) => Response | Promise<Response>) {
  const requests: Sent[] = [];
  const focused: { node?: Node } = {};
  let refreshes = 0;
  const globals = {
    document: { createElement: (tag: string) => new Node(tag, focused) },
    fetch: async (url: string, init: { method: string; body?: string }) => {
      const sent = { url, method: init.method, ...(init.body && { body: JSON.parse(init.body) }) };
      requests.push(sent);
      return answer(sent);
    },
    token: "tok",
    soon: () => void refreshes++,
    composing: false,
    deferred: undefined,
    render: () => {},
  };
  const made = new Function(...Object.keys(globals), `${SOURCE}\nreturn { waiverControl, reviewLine };`)(
    ...Object.values(globals),
  ) as {
    waiverControl: (evidence: object, head?: string) => Node | undefined;
    reviewLine: (review: object, waiver?: object) => Node;
  };
  return { ...made, requests, focused, refreshes: () => refreshes };
}
