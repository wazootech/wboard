import { PAGE as page } from "@/web/assets.ts";
import { MODEL } from "./board-load.ts";
import { Node } from "./start-card.ts";

const cut = (pattern: RegExp): string => {
  const found = pattern.exec(page.replaceAll("\r\n", "\n"))?.[0];
  if (!found) throw new Error(`the page no longer has ${pattern}`);
  return found;
};
const SOURCE = [
  cut(/const el = \(tag[\s\S]*?\n {6}\};\n/),
  cut(/\/\/ startTermsStart\n[\s\S]*?\/\/ startOptionsStart/),
  cut(/\/\/ startPicksStart\n[\s\S]*?\/\/ startControlEnd/),
].join("\n");

/** boardPage is the page's Start controls, with the first `onScreen` cards in view and reads limited to `limit` ms. */
export function boardPage(
  get: (url: string) => Promise<Response>,
  onScreen: number,
  limit = 15_000,
  choice = `cloud|${MODEL}`,
) {
  let observed = 0;
  let seen: (entries: { target: Node; isIntersecting: boolean }[]) => void = () => {};
  const unobserved: Node[] = [];
  class Observer {
    constructor(private readonly report: typeof seen) {
      seen = report;
    }
    observe(target: Node): void {
      const isIntersecting = observed++ < onScreen;
      queueMicrotask(() => this.report([{ target, isIntersecting }]));
    }
    unobserve(target: Node): void {
      unobserved.push(target);
    }
  }
  let flying = 0;
  const waiting: (() => void)[] = [];
  const asked: string[] = [];
  const statuses: number[] = [];
  let running = 0;
  let most = 0;
  // A browser keeps about 100 requests in flight on one connection.
  const fetcher = async (url: string, init?: { signal?: AbortSignal }) => {
    asked.push(url.split("?")[0]!);
    if (flying >= 100) await new Promise<void>((go) => waiting.push(go));
    else flying += 1;
    most = Math.max(most, ++running);
    await Bun.sleep(1);
    const given = new Promise<never>((_, fail) =>
      init?.signal?.addEventListener("abort", () => fail(new Error("late"))),
    );
    const response = await Promise.race([get(url), given]).catch((error: unknown) => {
      running -= 1;
      flying -= 1;
      statuses.push(0);
      throw error;
    });
    running -= 1;
    statuses.push(response.status);
    const next = waiting.shift();
    if (next) next();
    else flying -= 1;
    return response;
  };
  const globals = {
    document: { createElement: (tag: string) => new Node(tag) },
    fetch: fetcher,
    IntersectionObserver: Observer,
    AbortSignal: { timeout: () => AbortSignal.timeout(limit) },
    startOptions: () => ({ options: [{ value: choice, text: choice }] }),
    runners: [{ id: "m1", harnesses: ["claude-code"], runs: ["claude-code"] }],
    plan: undefined,
    signOut: "/signout",
    token: "c",
  };
  const { startControl, dropStarts } = new Function(
    ...Object.keys(globals),
    `${SOURCE}\nreturn { startControl, dropStarts };`,
  )(...Object.values(globals)) as {
    startControl(task: { id: string }): Node;
    dropStarts(columns: { cards: object[] }[]): void;
  };
  /** see reports a card coming into view or leaving it, as the browser's observer does. */
  const see = (target: Node, isIntersecting: boolean) => seen([{ target, isIntersecting }]);
  const settle = async () => {
    let last = -1;
    while (last !== statuses.length || flying > 0) {
      last = statuses.length;
      await Bun.sleep(100);
    }
  };
  return {
    draw: (tasks: string[]) => tasks.map((id) => startControl({ id })),
    asked,
    statuses,
    settle,
    most: () => most,
    dropStarts,
    unobserved,
    see,
  };
}
