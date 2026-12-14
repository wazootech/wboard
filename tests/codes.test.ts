import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readCookie, setCookie } from "@/hosted/cookies.ts";
import { CodeStore, handleCodes } from "@/worker/codes.ts";

function store(now: () => number): CodeStore {
  const db = new Database(":memory:");
  // Like a Durable Object's exec, this runs each statement at once, not when its rows are read.
  const exec = (query: string, ...bindings: (string | number | null)[]) => {
    const rows = db.query(query).all(...bindings) as Record<string, unknown>[];
    return { toArray: () => rows };
  };
  return new CodeStore({ exec }, now);
}

const DIGEST = "d".repeat(43);
const put = (codes: CodeStore, digest = DIGEST, until = "2000") =>
  handleCodes(
    new Request(`https://presence.internal/internal/codes/${digest}?until=${until}`, { method: "PUT" }),
    codes,
  );

test("a code is spent once, and forgotten only after it could no longer be redeemed", () => {
  let now = 1000;
  const codes = store(() => now);
  expect([put(codes).status, put(codes).status]).toEqual([204, 409]);
  now = 2000;
  expect(put(codes).status).toBe(409);
  now = 2001;
  expect(put(codes, DIGEST, "3000").status).toBe(204);
  expect([put(codes, "short").status, put(codes, DIGEST, "soon").status]).toEqual([400, 400]);
});

test("cookies are __Host- prefixed on HTTPS, and read back only under that name", () => {
  const https = new Request("https://board.test/");
  expect(setCookie(https, "wboard_session", "v", { maxAge: 60 })).toBe(
    "__Host-wboard_session=v; Path=/; Max-Age=60; HttpOnly; SameSite=Lax; Secure",
  );
  const planted = new Request("https://board.test/", { headers: { cookie: "wboard_session=evil" } });
  expect(readCookie(planted, "wboard_session")).toBeUndefined();
  const local = new Request("http://localhost/", { headers: { cookie: "wboard_session=v" } });
  expect(readCookie(local, "wboard_session")).toBe("v");
  expect(setCookie(local, "wboard_session", "v", { maxAge: 60 })).not.toContain("__Host-");
});
