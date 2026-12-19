/** Owed is how many old and new lines the current hunk still owes by its `@@` header. */
export type Owed = [old: number, current: number];

const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?: .*)?$/;

/** hunkOwed reads the line counts of an `@@` header (a missing count is 1), or undefined when it is malformed. */
export function hunkOwed(row: string): Owed | undefined {
  const m = HUNK.exec(row);
  if (!m) return undefined;
  const owed: Owed = [Number(m[1] ?? 1), Number(m[2] ?? 1)];
  return owed[0] === 0 && owed[1] === 0 ? undefined : owed;
}

/** takeLine spends one hunk line against the counts; false when the line is not allowed or the hunk owes none. */
export function takeLine(owed: Owed, row: string): boolean {
  const kind = row[0];
  if (kind === "\\") return true;
  if (kind === " " && owed[0] > 0 && owed[1] > 0) {
    owed[0]--;
    owed[1]--;
  } else if (kind === "-" && owed[0] > 0) owed[0]--;
  else if (kind === "+" && owed[1] > 0) owed[1]--;
  else return false;
  return true;
}
