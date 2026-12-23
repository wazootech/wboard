import { PING_TEXT } from "@/presence/run-wire.ts";

/** CONFIRM_MS is how long a host waits for the server to answer that a review is still wanted before giving up. */
export const CONFIRM_MS = 10 * 60_000;

/**
 * askText is a ping that the server answers only after it has read what the host sent before it (#388). The exact
 * PING_TEXT is answered by the runtime without waiting, so this one must differ. Every server since #259 answers it.
 */
export const askText = (id: string): string => JSON.stringify({ type: "ping", confirm: id });

interface Ask {
  id: string;
  status: string;
  done: (answered: boolean) => void;
}

/**
 * Heartbeat pings the server (#259) and asks it whether a run is still wanted (#388). Only one ping is out at a time,
 * so each pong answers the last one sent: a pong after an ask means the server read the status before it, and sent a
 * stop first when the run had ended. A question not yet answered is asked again on the next connection.
 */
export class Heartbeat {
  private readonly asks: Ask[] = [];
  private send?: (text: string) => void;
  private dead: () => void = () => {};
  private timer?: ReturnType<typeof setInterval>;
  private out: { ask?: Ask } | undefined;

  constructor(
    private readonly pingMs: number,
    private readonly confirmMs: number = CONFIRM_MS,
  ) {}

  /** start takes a registered connection; `dead` hears that a ping went unanswered for `pingMs`. */
  start(send: (text: string) => void, dead: () => void): void {
    this.stop();
    this.send = send;
    this.dead = dead;
    this.wait();
    if (this.asks.length > 0) this.emit();
  }

  /** stop forgets the connection, and the ping that was out on it. */
  stop(): void {
    clearInterval(this.timer);
    this.send = undefined;
    this.out = undefined;
  }

  /** pong takes the server's answer to the last ping. */
  pong(): void {
    const asked = this.out?.ask;
    this.out = undefined;
    if (asked) this.settle(asked, true);
    if (this.asks.length > 0) this.emit();
  }

  /** confirm sends a run's `status` and resolves true once the server answered, or false after `confirmMs`. */
  confirm(id: string, status: string): Promise<boolean> {
    return new Promise((resolve) => {
      const giveUp = setTimeout(() => this.settle(ask, false), this.confirmMs);
      const ask: Ask = { id, status, done: (answered) => (clearTimeout(giveUp), resolve(answered)) };
      this.asks.push(ask);
      if (!this.out) this.emit();
    });
  }

  private settle(ask: Ask, answered: boolean): void {
    const at = this.asks.indexOf(ask);
    if (at < 0) return;
    this.asks.splice(at, 1);
    ask.done(answered);
  }

  private wait(): void {
    clearInterval(this.timer);
    this.timer = setInterval(() => (this.out ? this.dead() : this.emit()), this.pingMs);
  }

  private emit(): void {
    if (!this.send) return;
    const ask = this.asks[0];
    this.out = { ...(ask && { ask }) };
    if (ask) this.send(ask.status);
    this.send(ask ? askText(ask.id) : PING_TEXT);
    this.wait();
  }
}
