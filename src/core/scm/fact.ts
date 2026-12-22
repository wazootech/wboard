/** Fact is one source-control fact: present with a value, absent by design, or unknown because it could not be read. */
export type Fact<T> =
  | { state: "present"; value: T }
  /** absent: the provider has no such thing. reason says why, for a person. */
  | { state: "absent"; reason: string }
  /** unknown: it may exist but was not read in full. Never satisfies a gate. */
  | { state: "unknown"; reason: string; part?: "required_list" };

/** presentOf wraps a value as a present fact. */
export function presentOf<T>(value: T): Fact<T> {
  return { state: "present", value };
}

/** absentOf makes an absent fact. */
export function absentOf<T>(reason: string): Fact<T> {
  return { state: "absent", reason };
}

/** unknownOf makes an unknown fact. */
export function unknownOf<T>(reason: string): Fact<T> {
  return { state: "unknown", reason };
}

/** holds is true only when the fact is present and `test` accepts its value. Absent and unknown never hold. */
export function holds<T>(fact: Fact<T>, test: (value: T) => boolean): boolean {
  return fact.state === "present" && test(fact.value);
}
