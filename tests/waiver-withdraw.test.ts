import { describe, expect, spyOn, test } from "bun:test";
import { revocationKey, signRevocation, verifiedRevocation, type WaiverRevocation } from "@/core/seal/revocation.ts";
import { verifiedWaiver, waiverKey } from "@/core/seal/waiver.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { seal } from "./fixtures/seal-fixtures.ts";
import { echo, failedScope, waiverWorld } from "./fixtures/waiver-world.ts";

type World = Awaited<ReturnType<typeof waiverWorld>>;
/** world is a waiver world whose run is recent enough to be on a card. */
const world = () => waiverWorld({ run: { startedAt: Date.now() } });
const SECRET = "ef".repeat(32);
const OTHER = "prof_00000000-0000-4000-8000-000000000007";
const yml = (waivers: string) => `sources:\n  - project: 1\nwaivers:\n${waivers}`;

const read = async (w: World, path: string) => {
  const headers = { [ORG_HEADER]: "acme" };
  return (await w.object.fetch(new Request(`https://presence.internal${path}`, { headers }))).json();
};
/** counted is what the gate reads. */
const counted = async (w: World) => (await read(w, `/internal/waivers/?run=${w.record.id}`)) as { id: string }[];
const shown = async (w: World) => {
  const body = (await read(w, "/internal/runs/?evidence")) as { data: Record<string, { waiver?: object }> };
  return body.data[w.record.task]?.waiver;
};
const withdraw = (w: World, waiverId: string, over: Parameters<World["send"]>[1] = {}) =>
  w.send("withdraw-waiver", { body: { waiverId }, ...over });
const stored = (w: World) =>
  w.sql
    .exec("SELECT detail FROM seal_waiver_revocations")
    .toArray()
    .map((r) => JSON.parse(String(r.detail)) as WaiverRevocation);
const asOther = (w: World, id: string) => {
  w.kv.set("github-profile:42", OTHER);
  w.kv.set(`profile:${OTHER}`, { id, github: { login: "ada" } });
};
const signed = async (w: World) => (await w.sign()).body;

describe("withdrawing a waiver", () => {
  test("records a signed withdrawal and its event, and leaves the waiver as it was", async () => {
    const w = await world();
    const waiver = await signed(w);
    const before = w.rows();
    expect(await shown(w)).toMatchObject({ id: waiver.id, signerLogin: "ada", withdrawn: false });
    const got = await withdraw(w, waiver.id);
    expect(got).toMatchObject({ status: 200, body: { waiverId: waiver.id, withdrawn: true } });
    const [record] = stored(w);
    expect(record).toMatchObject({ waiverId: waiver.id, withdrawnBy: waiver.waivedBy, org: "acme" });
    expect(verifiedRevocation(revocationKey(SECRET), record!, waiver)).toBe(true);
    expect(w.rows()).toEqual(before);
    expect(verifiedWaiver(waiverKey(SECRET), w.rows()[0]!)).toBe(true);
    const [first, second] = w.events();
    expect(String(second?.envelope)).toContain("settlement_withdrawn");
    expect(second?.work_item).toBe(w.record.task);
    expect(String(second?.envelope)).toContain(`"supersedes_seq":${Number(first?.seq)}`);
    expect(await counted(w)).toEqual([]);
    expect(await shown(w)).toEqual({
      id: waiver.id,
      signer: waiver.waivedBy,
      signerLogin: "ada",
      reasonCategory: "other",
      expiresAt: waiver.expiresAt,
      headSha: waiver.headSha,
      ownRun: true,
      withdrawn: true,
    });
  });

  test("the card says whether the signer started the run, and when the evidence was captured again", async () => {
    const w = await world();
    w.kv.set("github-profile:42", OTHER);
    w.kv.set(`profile:${OTHER}`, { id: OTHER, github: { login: "ada" } });
    await signed(w);
    expect(await shown(w)).toMatchObject({ ownRun: true });
    expect(await shown(w)).not.toHaveProperty("replaced");
    const first = w.seals[0]!;
    w.supersede(
      seal({
        ...first,
        id: "seal_again",
        capturedAt: first.capturedAt + 1,
        supersedesSealId: first.id,
        contentHash: "again",
      }),
    );
    expect(await shown(w)).toMatchObject({ replaced: true });
    const other = await waiverWorld({ run: { startedAt: Date.now(), userId: 7 } });
    await signed(other);
    expect(await shown(other)).toMatchObject({ ownRun: false });
  });

  test("a second withdrawal returns the first, and the person may sign a new waiver", async () => {
    const w = await world();
    const waiver = await signed(w);
    const first = await withdraw(w, waiver.id);
    expect((await withdraw(w, waiver.id)).body).toEqual(first.body);
    expect([stored(w).length, w.events().length]).toEqual([1, 2]);
    const next = await w.sign({ why: "a different reason", withdrawn: [waiver.id] });
    expect(next.status).toBe(200);
    expect(next.body.id).not.toBe(waiver.id);
    expect((await counted(w)).map((x) => x.id)).toEqual([next.body.id]);
    expect(await shown(w)).toMatchObject({ id: next.body.id, withdrawn: false });
  });

  test("the signer may withdraw with no role left and ownRuns false", async () => {
    const w = await world();
    const waiver = await signed(w);
    w.gh.permission = { permission: "read", role_name: "read" };
    w.gh.yml = yml("  ownRuns: false\n");
    expect((await withdraw(w, waiver.id)).status).toBe(200);
  });

  test("anyone else needs the minimum role on the waived repository, and ownRuns does not block", async () => {
    const w = await world();
    const waiver = await signed(w);
    asOther(w, OTHER);
    w.gh.yml = yml("  minimumRole: admin\n  ownRuns: false\n");
    const refused = await withdraw(w, waiver.id);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toContain("admin");
    expect(stored(w)).toEqual([]);
    w.gh.permission = { permission: "admin", role_name: "admin" };
    expect((await withdraw(w, waiver.id)).status).toBe(200);
    expect(stored(w)[0]!.withdrawnBy).toBe(OTHER);
  });

  test("needs this page, a session and an account, and names a waiver of this run", async () => {
    const w = await world();
    const waiver = await signed(w);
    for (const headers of [
      { cookie: "" },
      { "x-wboard-token": "wrong" },
      { origin: "https://evil.test" },
      { cookie: await w.cookie(null) },
      { cookie: "", authorization: "bearer wbs_x" },
    ] as Record<string, string>[])
      expect([401, 403]).toContain((await withdraw(w, waiver.id, { headers })).status);
    expect((await withdraw(w, "waiver_00000000-0000-0000-0000-000000000000")).status).toBe(404);
    expect((await w.send("withdraw-waiver", { body: {} })).status).toBe(400);
    expect(stored(w)).toEqual([]);
    expect(await counted(w)).toHaveLength(1);
  });

  test("the table refuses an update, a delete and a replacing insert", async () => {
    const w = await world();
    await withdraw(w, (await signed(w)).id);
    for (const sql of [
      "UPDATE seal_waiver_revocations SET detail = '{}'",
      "DELETE FROM seal_waiver_revocations",
      "INSERT OR REPLACE INTO seal_waiver_revocations SELECT waiver_id, '{}' FROM seal_waiver_revocations",
    ])
      expect(() => w.sql.exec(sql)).toThrow("append-only");
  });
});

describe("a withdrawal that does not verify", () => {
  const bad = async (over: Partial<WaiverRevocation> | string) => {
    const w = await world();
    const waiver = await signed(w);
    const other = await world();
    const theirs = await signed(other);
    await withdraw(other, theirs.id);
    const detail = typeof over === "string" ? over : JSON.stringify({ ...stored(other)[0], ...over });
    w.sql.exec("INSERT INTO seal_waiver_revocations (waiver_id, detail) VALUES (?, ?)", waiver.id, detail);
    return { w, waiver };
  };

  test("never revives the waiver, and is shown and logged rather than hidden", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    for (const over of ["not json", { signature: "0".repeat(64) }, { org: "other" }, {}]) {
      const { w, waiver } = await bad(over);
      expect(await counted(w)).toEqual([]);
      expect(await shown(w)).toMatchObject({ id: waiver.id, withdrawn: true, unverified: true });
      const again = await withdraw(w, waiver.id);
      expect(again.status).toBe(409);
      expect(again.body.error).toContain("does not verify");
    }
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("what a withdrawal's signature covers", () => {
  const of = { org: "acme", runId: "ws_1", id: "waiver_1" };
  const body = {
    id: "revocation_1",
    org: "acme",
    runId: "ws_1",
    waiverId: "waiver_1",
    withdrawnBy: OTHER,
    signedAt: 1,
  };
  const key = revocationKey(SECRET);

  test("a record signed for these names verifies", () => {
    expect(verifiedRevocation(key, signRevocation(key, body), of)).toBe(true);
  });
  for (const [name, record] of [
    ["another signature", { ...signRevocation(key, body), signature: "0".repeat(64) }],
    ["a changed field", { ...signRevocation(key, body), withdrawnBy: "prof_x" }],
    ["another org", signRevocation(key, { ...body, org: "other" })],
    ["another run", signRevocation(key, { ...body, runId: "ws_2" })],
    ["another waiver", signRevocation(key, { ...body, waiverId: "waiver_2" })],
    ["the waiver key", signRevocation(waiverKey(SECRET), body)],
    ["a float time", { ...signRevocation(key, body), signedAt: 1.5 }],
    ["an ill-formed string", { ...signRevocation(key, body), withdrawnBy: "\ud800" }],
  ] as const)
    test(`${name} does not verify`, () => {
      expect(verifiedRevocation(key, record, of)).toBe(false);
    });
});

describe("damaged or missing rows", () => {
  test("a waiver row that cannot be read or verified is left out, and the card keeps its evidence", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    for (const detail of ["not json", "null", JSON.stringify({ signedAt: 1.5 })]) {
      const w = await world();
      w.sql.exec("INSERT INTO seal_waivers (id, run_id, signed_at, detail) VALUES ('w', ?, 1, ?)", w.record.id, detail);
      expect(await counted(w)).toEqual([]);
      const cards = (await read(w, "/internal/runs/?evidence")) as { data: object };
      expect(Object.keys(cards.data)).toEqual([w.record.task]);
    }
    log.mockRestore();
  });

  test("a lost record does not revive a waiver the event log shows withdrawn", async () => {
    const log = spyOn(console, "error").mockImplementation(() => {});
    const w = await world();
    const waiver = await signed(w);
    await withdraw(w, waiver.id);
    w.sql.exec("DROP TRIGGER seal_waiver_revocations_no_delete");
    w.sql.exec("DELETE FROM seal_waiver_revocations");
    expect(await counted(w)).toEqual([]);
    expect(await shown(w)).toMatchObject({ withdrawn: true, unverified: true });
    log.mockRestore();
  });
});

describe("signing during a withdrawal", () => {
  test("a repeat of the old request is refused; a new preview may sign", async () => {
    const w = await world();
    const before = echo((await w.send("settlement-waiver")).body);
    const first = (await w.send("waive-settlement", { body: before })).body;
    await withdraw(w, first.waiverId);
    const again = await w.send("waive-settlement", { body: before });
    expect(again.status).toBe(409);
    expect(again.body.error).toContain("withdrawn since the preview");
    expect(w.rows()).toHaveLength(1);
    expect((await w.send("waive-settlement")).status).toBe(200);
    expect(w.rows()).toHaveLength(2);
  });

  test("a withdrawal that lands after the Worker's checks refuses the write", async () => {
    const w = await world();
    const waiver = await signed(w);
    await withdraw(w, waiver.id);
    const late = await w.sign();
    expect(late.status).toBe(409);
    expect(late.body.error).toContain("withdrawn since the preview");
    expect(w.rows()).toHaveLength(1);
  });
});

describe("the edges of withdrawing", () => {
  test("another person needs the role on every waived repository", async () => {
    const two = () => [failedScope(), failedScope("acme/lib")];
    const w = await waiverWorld({ seals: (runId) => [seal({ runId, scopes: two() })] });
    const { id } = (await w.sign({ scopes: ["acme/app", "acme/lib"] })).body;
    asOther(w, OTHER);
    let asked = 0;
    w.gh.onPermission = () => {
      if (++asked === 2) w.gh.permission = { permission: "read", role_name: "read" };
    };
    expect((await withdraw(w, id)).status).toBe(403);
    expect(asked).toBe(2);
    expect(stored(w)).toEqual([]);
  });

  test("the store withdraws a waiver only under its own run", async () => {
    const w = await world();
    const waiver = await signed(w);
    const headers = { [ORG_HEADER]: "acme" };
    const body = JSON.stringify({ userId: 42, waiverId: waiver.id });
    const url = "https://presence.internal/internal/seals/ws_other/withdraw-waiver";
    const got = await w.object.fetch(new Request(url, { method: "POST", headers, body }));
    expect(got.status).toBe(409);
    expect(await got.text()).toContain("no such waiver");
    expect(stored(w)).toEqual([]);
  });

  test("the row and its event are written together or not at all", async () => {
    const w = await world();
    const waiver = await signed(w);
    w.sql.exec("CREATE TRIGGER no_events BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'no events'); END");
    expect((await withdraw(w, waiver.id)).status).toBe(409);
    expect(stored(w)).toEqual([]);
    expect(await counted(w)).toHaveLength(1);
  });
});
