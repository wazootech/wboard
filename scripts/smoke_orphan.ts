import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

/**
 * driveOrphan proves the `sessions_orphan` trigger on Workers SQLite: a raw insert with no delegation, and one naming
 * a delegation that does not exist, both abort with `orphan run`. No route can reach this, because reserveStart
 * refuses first, so a bare Durable Object bundled from `orphan_object.ts` takes the inserts (#265).
 */
export async function driveOrphan(outdir: string): Promise<void> {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "orphan_object.ts")],
    outdir: join(outdir, "orphan"),
    target: "browser",
    format: "esm",
    external: ["cloudflare:workers"],
  });
  if (!built.success) throw new Error(`bundling the orphan object failed: ${built.logs.join("\n")}`);
  const path = join(outdir, "orphan", "orphan_object.js");
  const options = convertV4MiniflareOptions({
    cf: false,
    modules: [{ type: "ESModule", path, contents: await readFile(path, "utf8") }],
    modulesRoot: join(outdir, "orphan"),
    compatibilityDate: "2026-12-01",
    durableObjects: { ORPHAN: { className: "OrphanObject", useSQLite: true } },
  });
  const mf = new Miniflare(options);
  try {
    const namespace = await mf.getDurableObjectNamespace("ORPHAN");
    const insert = async (name: string, query: string) => {
      const response = await namespace.get(namespace.idFromName(name)).fetch(`https://orphan.internal/${query}`);
      return { status: response.status, text: await response.text() };
    };
    const cases = [
      ["none", ""],
      ["unknown", "?delegation=dlg_nobody"],
    ] as const;
    for (const [name, query] of cases) {
      const result = await insert(name, query);
      if (result.status === 200 || !result.text.includes("orphan run"))
        throw new Error(`an orphan insert (${name}) was not refused by the trigger: ${result.status} ${result.text}`);
    }
  } finally {
    await mf.dispose();
  }
}
