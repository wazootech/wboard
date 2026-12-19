import { describe, expect, test } from "bun:test";
import type { HubSocket, SocketTag } from "@/worker/hub.ts";
import { closeOlder, hostSocket } from "@/worker/host-socket.ts";

/** FakeSocket is a host socket that records what it was sent and whether it was closed. */
interface FakeSocket extends HubSocket {
  sent: string[];
  closed: boolean;
}

const host = (login: string, machine: string, id: string, registeredAt?: number): FakeSocket => {
  const tag: SocketTag = {
    kind: "runner",
    login,
    runner: { id, login, machine, harnesses: ["claude-code"] },
    ...(registeredAt !== undefined && { registeredAt }),
  };
  const socket: FakeSocket = {
    sent: [],
    closed: false,
    send: (text) => void socket.sent.push(text),
    close: () => void (socket.closed = true),
    tag: () => tag,
    retag: () => {},
  };
  return socket;
};

describe("a host's newest connection gets its runs (#281)", () => {
  test("a stale socket listed after the new one is not chosen", () => {
    const fresh = host("ada", "laptop", "r-new", 2_000);
    const stale = host("ada", "laptop", "r-old", 1_000);
    expect(hostSocket([fresh, stale], "ada", "laptop")).toBe(fresh);
    expect(hostSocket([stale, fresh], "ada", "laptop")).toBe(fresh);
  });

  test("sockets from before registrations were stamped keep the list order", () => {
    const [a, b] = [host("ada", "laptop", "r-1"), host("ada", "laptop", "r-2")];
    expect(hostSocket([a, b], "ada", "laptop")).toBe(b);
  });

  test("another login or machine is never chosen", () => {
    const sockets = [host("bob", "laptop", "r-b", 9_000), host("ada", "desk", "r-d", 9_000)];
    expect(hostSocket(sockets, "ada", "laptop")).toBeUndefined();
  });

  test("an accepted hello closes and forgets the host's older sockets only", () => {
    const fresh = host("ada", "laptop", "r-new", 2_000);
    const stale = host("ada", "laptop", "r-old", 1_000);
    const others = [host("ada", "desk", "r-d", 1_000), host("bob", "laptop", "r-b", 1_000)];
    const forgotten: string[] = [];
    closeOlder([stale, fresh, ...others], fresh, (id) => forgotten.push(id));
    expect(stale.closed).toBe(true);
    expect(forgotten).toEqual(["r-old"]);
    expect([fresh, ...others].map((socket) => socket.closed)).toEqual([false, false, false]);
  });

  test("the current socket is kept when the list wraps it anew", () => {
    const fresh = host("ada", "laptop", "r-new", 2_000);
    const listed = host("ada", "laptop", "r-new", 2_000);
    const forgotten: string[] = [];
    closeOlder([listed], fresh, (id) => forgotten.push(id));
    expect(listed.closed).toBe(false);
    expect(forgotten).toEqual([]);
  });

  test("a socket that throws on close is still forgotten", () => {
    const fresh = host("ada", "laptop", "r-new", 2_000);
    const stale = host("ada", "laptop", "r-old", 1_000);
    stale.close = () => {
      throw new Error("already closed");
    };
    const forgotten: string[] = [];
    closeOlder([stale, fresh], fresh, (id) => forgotten.push(id));
    expect(forgotten).toEqual(["r-old"]);
  });
});
