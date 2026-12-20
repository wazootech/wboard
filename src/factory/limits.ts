import type { FactoryFiles, Refusal } from "@/factory/types.ts";

/** LIMITS are the bounds on an untrusted factory. Sizes are in bytes. */
export const LIMITS = {
  factoryBytes: 32 * 1024,
  workerBytes: 64 * 1024,
  totalBytes: 512 * 1024,
  workers: 32,
  depth: 8,
  nameChars: 80,
  ignoredNames: 20,
  refusals: 20,
} as const;

/** WORKER_NAME is the shape of a worker's directory name. */
export const WORKER_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const TEXT = new TextEncoder();

/** lf turns CRLF into LF. Every hash is taken after it. */
export function lf(text: string): string {
  return text.replaceAll("\r\n", "\n");
}

/** safeName makes a key fit to print: only `[A-Za-z0-9_.-]`, at most 64 characters, the rest becomes `?`. */
export function safeName(key: string): string {
  return key.slice(0, 64).replace(/[^A-Za-z0-9_.-]/g, "?");
}

/** checkLimits refuses a file set that is too large or has a worker name that is not allowed. */
export function checkLimits(files: FactoryFiles): Refusal[] {
  const out: Refusal[] = [];
  const names = Object.keys(files.workers);
  const size = (text: string) => TEXT.encode(text).length;
  if (size(files.factory) > LIMITS.factoryBytes) out.push({ section: "factory.yaml", reason: "file is over 32 KiB" });
  if (names.length > LIMITS.workers) out.push({ section: "workers", reason: "more than 32 workers" });
  for (const name of names) {
    if (!WORKER_NAME.test(name)) out.push({ section: `workers/${safeName(name)}`, reason: "worker name not allowed" });
    if (size(files.workers[name] ?? "") > LIMITS.workerBytes)
      out.push({ section: `workers/${safeName(name)}/worker.md`, reason: "file is over 64 KiB" });
  }
  const total = size(files.factory) + names.reduce((sum, name) => sum + size(files.workers[name] ?? ""), 0);
  if (total > LIMITS.totalBytes) out.push({ section: "factory", reason: "files total over 512 KiB" });
  return out;
}
