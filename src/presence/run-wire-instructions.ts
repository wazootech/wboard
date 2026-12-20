/** RoleInstructions names the checked instructions of a factory role: never their text, which the host reads itself. */
export interface RoleInstructions {
  /** role is the worker's directory name. */
  role: string;
  /** commit is the factory commit the instructions are read at, a full SHA. */
  commit: string;
  /** hash is SHA-256 of the LF-normalised body of `workers/<role>/worker.md`. */
  hash: string;
}

/** parseInstructions reads the optional role fields: undefined when absent, null when present but malformed. */
export function parseInstructions(value: unknown): RoleInstructions | null | undefined {
  if (value === undefined) return undefined;
  const { role, commit, hash } = (value ?? {}) as Record<string, unknown>;
  const ok = (v: unknown, pattern: RegExp): v is string => typeof v === "string" && pattern.test(v);
  if (!ok(role, /^[a-z0-9][a-z0-9_-]{0,63}$/) || !ok(commit, /^[0-9a-f]{40}$/) || !ok(hash, /^[0-9a-f]{64}$/))
    return null;
  return { role, commit, hash };
}
