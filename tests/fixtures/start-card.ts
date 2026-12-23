import { PAGE as page } from "@/web/assets.ts";

// The page's script is plain browser code, so the Start control runs here over a small stand-in for the DOM.
const cut = (pattern: RegExp): string => {
  const found = pattern.exec(page.replaceAll("\r\n", "\n"))?.[0];
  if (!found) throw new Error(`the page no longer has ${pattern}`);
  return found;
};
const SOURCE = [
  cut(/const el = \(tag[\s\S]*?\n {6}\};\n/),
  cut(/\/\/ startPicksStart\n[\s\S]*?\/\/ startControlEnd/),
].join("\n");

/** Node is a fake element: only what the Start control uses. A select reads as the DOM's does. */
export class Node {
  children: (Node | string)[] = [];
  hidden = false;
  textContent = "";
  title = "";
  disabled = false;
  dataset: Record<string, string> = {};
  private chosen: string | undefined;
  private readonly listeners = new Map<string, () => void>();
  constructor(readonly tag: string) {}
  append(...children: (Node | string)[]): void {
    this.children.push(...children);
  }
  replaceChildren(...children: Node[]): void {
    this.children = children;
    this.chosen = undefined;
  }
  get options(): Node[] {
    return this.children.filter((child): child is Node => child instanceof Node);
  }
  get value(): string {
    if (this.tag !== "select") return this.chosen ?? "";
    if (this.chosen === undefined) return this.options[0]?.value ?? "";
    return this.options.some((option) => option.value === this.chosen) ? this.chosen : "";
  }
  set value(next: string) {
    this.chosen = next;
  }
  readonly attributes: Record<string, string> = {};
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  addEventListener(event: string, listener: () => void): void {
    this.listeners.set(event, listener);
  }
  fire(event: string): void {
    this.listeners.get(event)?.();
  }
}

/** Card is one rendered Start control. */
export interface Card {
  /** host is the menu of hosts, harnesses and cloud models. */
  host: Node;
  role: Node;
  button: Node;
  /** message is the line under the control that names a gone role or why roles could not be read. */
  message: Node;
}

/** Reply is what `/api/roles` answers. */
export interface Reply {
  status: number;
  body: unknown;
}

/** startPage loads the page's Start control, answering each role read with the next reply. */
export function startPage(...replies: Reply[]) {
  const sent: string[] = [];
  let reads = 0;
  const fetchRoles = async () => {
    const reply = replies[Math.min(reads++, replies.length - 1)]!;
    return Response.json(reply.body, { status: reply.status });
  };
  const globals = {
    document: { createElement: (tag: string) => new Node(tag) },
    fetch: fetchRoles,
    startOptions: () => ({
      options: [
        { value: "m1|claude-code", text: "laptop" },
        { value: "cloud|m", text: "cloud" },
      ],
    }),
    // Cloud terms are not what these tests look at.
    shownTerms: { peek: () => undefined, load: async () => ({}) },
    show: (card: { shown: unknown }, painted: unknown) => (card.shown = painted),
    runners: [{ id: "m1", harnesses: ["claude-code"], runs: ["claude-code"] }],
    plan: undefined,
    signOut: "/signout",
    SUBSCRIPTION: "subscription",
    start: (card: { pick(): { role: string } }) => void sent.push(card.pick().role),
  };
  const startControl = new Function(...Object.keys(globals), `${SOURCE}\nreturn startControl;`)(
    ...Object.values(globals),
  ) as (task: { id: string }) => Node;
  /** render draws the card as a board refresh does, and waits for the role list. */
  const render = async (): Promise<Card> => {
    const [row, , message] = startControl({ id: "acme/app#7" }).options as [Node, Node, Node];
    const [host, role, button] = row.options as [Node, Node, Node];
    await Bun.sleep(5);
    return { host, role, button, message };
  };
  return { render, sent, reads: () => reads };
}

const OFFER_SOURCE = [
  cut(/const el = \(tag[\s\S]*?\n {6}\};\n/),
  cut(/\/\/ startTermsStart\n[\s\S]*?\/\/ startOptionsStart/),
  cut(/\/\/ startPicksStart\n[\s\S]*?\/\/ startControlEnd/),
].join("\n");

/** offerPage renders Start controls with the page's own terms cache and Start, answered by `server`. */
export async function offerPage(server: (url: string, body?: Record<string, unknown>) => Promise<Response>) {
  /** offers is what the board offers now; a test changes it and refreshes. */
  const offers = { choices: ["m1|claude-code", "cloud|m"], selected: undefined as string | undefined };
  const globals = {
    document: { createElement: (tag: string) => new Node(tag) },
    fetch: (url: string, init?: { body: string }) => server(url, init?.body ? JSON.parse(init.body) : undefined),
    token: "tok",
    startOptions: () => ({
      options: offers.choices.map((value) => ({ value, text: value })),
      selected: offers.selected,
    }),
    runners: [{ id: "m1", harnesses: ["claude-code"], runs: ["claude-code"] }],
    plan: undefined,
    signOut: "/signout",
  };
  const { startControl, dropStarts } = new Function(
    ...Object.keys(globals),
    `${OFFER_SOURCE}\nreturn { startControl, dropStarts };`,
  )(...Object.values(globals)) as {
    startControl(task: { id: string }): Node;
    dropStarts(columns: { cards: { column: string; holder?: object; task: { id: string } }[] }[]): void;
  };
  /** settle lets everything that does not wait on a held reply run. */
  const settle = async () => {
    for (let turn = 0; turn < 3; turn++) await new Promise((done) => setImmediate(done));
  };
  const draw = (id = "acme/app#7") => {
    const [row, line] = startControl({ id }).options as [Node, Node];
    const [host, role, button] = row.options as [Node, Node, Node];
    return { host, role, button, line };
  };
  const page = {
    ...draw(),
    settle,
    draw,
    offers,
    dropStarts,
    /** refresh draws the card again, as a board refresh does. */
    refresh: async () => {
      Object.assign(page, draw());
      await settle();
    },
    /** pick changes a menu as a person does, and waits for what follows. */
    pick: async (menu: Node, value: string) => {
      menu.value = value;
      menu.fire("change");
      await settle();
    },
    click: async () => {
      if (!page.button.disabled) page.button.fire("click");
      await settle();
    },
  };
  await settle();
  return page;
}
