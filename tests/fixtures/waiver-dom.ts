/** Focus is which element has it; undefined is the page's body. */
export interface Focus {
  node?: Node;
}

/**
 * Node is a fake element that behaves like a browser's where the waiver panel depends on it: children that are not nodes
 * become text (so `undefined` shows as a word), removing or disabling the focused element drops focus, and a select
 * starts on its first option.
 */
export class Node {
  children: (Node | string)[] = [];
  parent?: Node;
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  className = "";
  value = "";
  tabIndex?: number;
  /** focusedWith is what the last focus() call was given. */
  focusedWith?: { preventScroll?: boolean };
  hidden = false;
  private own = "";
  private off = false;
  private readonly listeners = new Map<string, () => void>();
  constructor(
    readonly tag: string,
    private readonly focused: Focus,
    private readonly root = tag === "main",
  ) {}
  get textContent(): string {
    return this.own || this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("\n");
  }
  set textContent(text: string) {
    this.own = text;
  }
  get disabled(): boolean {
    return this.off;
  }
  set disabled(next: boolean) {
    this.off = next;
    if (next && this.focused.node === this) this.focused.node = undefined;
  }
  get isConnected(): boolean {
    return this.root || (this.parent?.isConnected ?? false);
  }
  append(...children: unknown[]): void {
    for (const child of children) {
      if (!(child instanceof Node)) this.children.push(String(child));
      else {
        child.parent?.remove(child);
        child.parent = this;
        this.children.push(child);
      }
    }
  }
  replaceChildren(...children: unknown[]): void {
    for (const child of this.children.slice()) if (child instanceof Node) this.remove(child);
    this.children = [];
    this.append(...children);
  }
  private remove(child: Node): void {
    if (this.focused.node && child.contains(this.focused.node)) this.focused.node = undefined;
    this.children = this.children.filter((c) => c !== child);
    child.parent = undefined;
  }
  contains(other: Node | undefined): boolean {
    return this.all().includes(other as Node);
  }
  /** closest and querySelector know only the `.class` and tag selectors the page uses here. */
  closest(selector: string): Node | null {
    return this.matches(selector) ? this : (this.parent?.closest(selector) ?? null);
  }
  querySelectorAll(selector: string): Node[] {
    return this.all().filter((node) => node.matches(selector));
  }
  querySelector(selector: string): Node | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  private matches(selector: string): boolean {
    return selector.startsWith(".") ? this.className.split(" ").includes(selector.slice(1)) : this.tag === selector;
  }
  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
  }
  addEventListener(event: string, listener: () => void): void {
    this.listeners.set(event, listener);
  }
  /** fire runs a listener even on a disabled button, as a second click already queued would. */
  fire(event: string): void {
    this.listeners.get(event)?.();
  }
  focus(options?: { preventScroll?: boolean }): void {
    this.focused.node = this;
    this.focusedWith = options;
  }
  setSelectionRange(): void {}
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
