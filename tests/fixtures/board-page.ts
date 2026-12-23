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
  class Observer {
    constructor(private readonly seen: (entries: { target: Node; isIntersecting: boolean }[]) => void) {}
    observe(target: Node): void {
      const isIntersecting = observed++ < onScreen;
      queueMicrotask(() => this.seen([{ target, isIntersecting }]));
    }
    unobserve(): void {}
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
  const startControl = new Function(...Object.keys(globals), `${SOURCE}\nreturn startControl;`)(
    ...Object.values(globals),
  ) as (task: { id: string }) => Node;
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
  };
}
