import type { PermissionBits, Preset } from "@/core/delegation/types.ts";

const KEYS = ["edit", "shell", "network", "externalWrite", "merge"] as const;

const NONE: Readonly<PermissionBits> = Object.freeze({
  edit: false,
  shell: false,
  network: false,
  externalWrite: false,
  merge: false,
});

/** PRESETS maps each preset name to its exact, frozen bit set. */
export const PRESETS: Readonly<Record<Preset, Readonly<PermissionBits>>> = Object.freeze({
  observe: NONE,
  edit: Object.freeze({ ...NONE, edit: true }),
  supervised: Object.freeze({ ...NONE, edit: true, externalWrite: true }),
  autonomous: Object.freeze({ edit: true, shell: true, network: true, externalWrite: true, merge: true }),
});

/** isPermissionBits reports whether a value is an object with exactly the five boolean bits. */
export function isPermissionBits(v: unknown): v is PermissionBits {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const rec = v as Record<string, unknown>;
  return Object.keys(rec).length === KEYS.length && KEYS.every((k) => typeof rec[k] === "boolean");
}

/** bitNames lists the names of the set bits, in a fixed order. */
export function bitNames(bits: PermissionBits): string[] {
  return KEYS.filter((k) => bits[k]);
}

/** presetOf returns the preset whose bits match exactly, or null for a custom set. */
export function presetOf(bits: PermissionBits): Preset | null {
  for (const name of Object.keys(PRESETS) as Preset[]) {
    if (KEYS.every((k) => PRESETS[name][k] === bits[k])) return name;
  }
  return null;
}

/** labelOf is the preset name on an exact match, otherwise `custom: ` and the set bits. Computed, never stored. */
export function labelOf(bits: PermissionBits): string {
  return presetOf(bits) ?? `custom: ${bitNames(bits).join(", ")}`;
}

/** isSubset reports whether every bit set in `sub` is also set in `sup`. */
export function isSubset(sub: PermissionBits, sup: PermissionBits): boolean {
  return KEYS.every((k) => !sub[k] || sup[k]);
}

/** ceilingAllows reports whether a requested bit set fits inside the ceiling bits. */
export function ceilingAllows(ceiling: PermissionBits, requested: PermissionBits): boolean {
  return isSubset(requested, ceiling);
}
