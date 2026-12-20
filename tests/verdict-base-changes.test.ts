import { expect, test } from "bun:test";
import { readBaseChanges } from "@/github/base-changes.ts";

const ref = { owner: "o", repo: "r", number: 1 };
function reader(body: unknown, status = 200) {
  const calls: string[] = [];
  const fetch = (async (url: string) => {
    calls.push(url);
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof globalThis.fetch;
  return { read: { fetch }, calls };
}

test("lists the changed paths, with renames under both names", async () => {
  const { read, calls } = reader({
    total_commits: 1,
    files: [{ filename: "a.ts" }, { filename: "n.ts", previous_filename: "o.ts" }],
  });
  const result = await readBaseChanges(read, ref, "x", "y");
  expect(result).toEqual({ paths: ["a.ts", "n.ts", "o.ts"], cut: false });
  expect(calls[0]).toContain("/repos/o/r/compare/x...y");
});

test("a list of 300 files or a list that fell short is cut", async () => {
  const many = Array.from({ length: 300 }, (_, i) => ({ filename: `f${i}` }));
  expect((await readBaseChanges(reader({ total_commits: 1, files: many }).read, ref, "x", "y")).cut).toBe(true);
  expect((await readBaseChanges(reader({ total_commits: 2, files: [] }).read, ref, "x", "y")).cut).toBe(true);
});

test("a read failure throws", async () => {
  await expect(readBaseChanges(reader({}, 500).read, ref, "x", "y")).rejects.toThrow();
});
