import { readFileSync, writeFileSync } from "node:fs";
import { loadConfig } from "@/config/load.ts";
import { ConfigError } from "@/config/parse.ts";
import { verifyExport } from "@/core/log/export.ts";
import { githubToken } from "@/github/client.ts";
import { PresenceError } from "@/presence/client.ts";

/** LogOptions are the flags `wboard log` takes. */
export interface LogOptions {
  config?: string;
  /** The last sequence already held; the export starts after it. */
  after?: string;
  /** How many events to export, at most 5,000. */
  count?: string;
  /** A file to write the export to; without it the export goes to stdout. */
  out?: string;
}

function whole(text: string | undefined, name: string, fallback: number): number {
  const value = Number(text ?? fallback);
  if (!Number.isSafeInteger(value) || value < 0) throw new ConfigError(`--${name} must be a whole number`);
  return value;
}

/** exportLog downloads one page of the org's event log as NDJSON. The member needs export authorization. */
export async function exportLog(options: LogOptions, fetcher: typeof fetch = fetch): Promise<number> {
  const { server } = loadConfig(options.config).config;
  if (!server) throw new ConfigError("wboard log export needs server: in wboard.yml");
  const query = `after=${whole(options.after, "after", 0)}&limit=${whole(options.count, "count", 5000)}`;
  const response = await fetcher(`${server}/v1/events/export?${query}`, {
    headers: { authorization: `bearer ${githubToken()}`, "user-agent": "wboard" },
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { error?: unknown };
    throw new PresenceError(String(detail.error ?? `export failed (${response.status})`), undefined, response.status);
  }
  const text = await response.text();
  if (options.out) writeFileSync(options.out, text);
  else process.stdout.write(text);
  return 0;
}

/** verifyLog checks an export file offline and prints the first broken sequence. It returns 1 on a break. */
export function verifyLog(file: string | undefined): number {
  if (!file) throw new ConfigError("name an export file: wboard log verify FILE");
  const result = verifyExport(readFileSync(file, "utf8"));
  if (result.ok) process.stdout.write(`ok: ${result.count} events verified\n`);
  else process.stdout.write(`broken at seq ${result.brokenSeq} (${result.why})\n`);
  return result.ok ? 0 : 1;
}
