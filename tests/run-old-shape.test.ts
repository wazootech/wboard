import { expect, test } from "bun:test";
import type { RunRecord } from "@/core/run.ts";
import { RunStore } from "@/worker/runs.ts";
import { memorySql } from "./fixtures/memory-sql.ts";
import { OLD_ROWS } from "./fixtures/old-run.ts";

const AT = 864_000_000;

/** oldWorld holds the old-shape rows, inserted as the table stores them and not through `RunStore.add`. */
function oldWorld(extra: Record<string, unknown> = {}) {
  const sql = memorySql();
  const runs = new RunStore(sql, () => AT);
  for (const old of OLD_ROWS) {
    const detail = JSON.stringify({ ...old.detail, ...extra });
    const columns = "id, task, user_id, state, intent_key, started_at, detail, delegation, legacy";
    sql.exec(
      `INSERT INTO sessions (${columns}) VALUES (?, ?, 42, ?, ?, ?, ?, ?, ?)`,
      old.id,
      old.task,
      old.state,
      old.intentKey,
      old.detail.startedAt as number,
      detail,
      old.delegation,
      old.legacy,
    );
  }
  return { sql, runs };
}

test("old rows read with a default kind through every read path", () => {
  const { runs } = oldWorld();
  const kinds = (list: ({ kind: string } | undefined)[]) => list.map((run) => run?.kind);
  expect(kinds(OLD_ROWS.map((old) => runs.get(old.id)))).toEqual(["cloud", "local", "cloud"]);
  expect(kinds(runs.live())).toEqual(["cloud", "local", "cloud"]);
  expect(kinds(runs.forTask("acme/app#7"))).toEqual(["cloud", "local", "cloud"]);
  expect(runs.byIntent("old|ws_old_host")?.kind).toBe("local");
});

test("the legacy row stays legacy with no delegation", () => {
  const legacy = oldWorld().runs.get("ws_old_legacy");
  expect(legacy?.legacy).toBe(true);
  expect(legacy?.delegation).toBeUndefined();
});

test("updating an old run writes kind, and it reads back the same", () => {
  const { sql, runs } = oldWorld();
  const before = runs.get("ws_old_host") as RunRecord;
  runs.update("ws_old_host", { url: "https://example.test/run" });
  const stored = JSON.parse(
    String(sql.exec("SELECT detail FROM sessions WHERE id = 'ws_old_host'").toArray()[0]?.detail),
  );
  expect(stored.kind).toBe("local");
  expect(runs.get("ws_old_host")).toEqual({ ...before, url: "https://example.test/run" });
});

test("a record with an unknown extra field reads without loss", () => {
  const run = oldWorld({ futureField: { a: 1 } }).runs.get("ws_old_cloud");
  expect((run as unknown as Record<string, unknown>).futureField).toEqual({ a: 1 });
});
