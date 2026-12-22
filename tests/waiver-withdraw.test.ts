import { describe, expect, spyOn, test } from "bun:test";
import { revocationKey, verifiedRevocation, type WaiverRevocation } from "@/core/seal/revocation.ts";
import { verifiedWaiver, waiverKey } from "@/core/seal/waiver.ts";
import { ORG_HEADER } from "@/worker/route.ts";
import { waiverWorld } from "./fixtures/waiver-world.ts";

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
    expect(String(second?.envelope)).toContain(`"supersedes_seq":${Number(first?.seq)}`);
    expect(await counted(w)).toEqual([]);
    expect(await shown(w)).toEqual({
      id: waiver.id,
      signer: waiver.waivedBy,
      signerLogin: "ada",
      reasonCategory: "other",
      expiresAt: waiver.expiresAt,
      withdrawn: true,
    });
  });

  test("a second withdrawal returns the first, and the person may sign a new waiver", async () => {
    const w = await world();
    const waiver = await signed(w);
    const first = await withdraw(w, waiver.id);
    expect((await withdraw(w, waiver.id)).body).toEqual(first.body);
    expect([stored(w).length, w.events().length]).toEqual([1, 2]);
    const next = await w.sign({ why: "a different reason" });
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
