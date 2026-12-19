import { isAlias, parseDocument, visit } from "yaml";
import { LIMITS } from "@/factory/limits.ts";
import type { YamlResult } from "@/factory/types.ts";

/** isPlain is true for a value made only of scalars, arrays and plain objects, so a `!!set`, `!!omap` or `!!binary` is not. */
function isPlain(value: unknown): boolean {
  if (value === null || typeof value !== "object") return typeof value !== "function" && typeof value !== "symbol";
  if (Array.isArray(value)) return value.every(isPlain);
  const proto: unknown = Object.getPrototypeOf(value);
  return (proto === Object.prototype || proto === null) && Object.values(value).every(isPlain);
}

/** depthOf is how deeply a parsed value nests; a scalar is 0. */
function depthOf(value: unknown): number {
  if (value === null || typeof value !== "object") return 0;
  const children = Array.isArray(value) ? value : Object.values(value);
  return 1 + children.reduce<number>((deepest, child) => Math.max(deepest, depthOf(child)), 0);
}

/**
 * parseYaml reads untrusted YAML. A syntax error, a duplicate key, any alias, or nesting past 8 refuses, with a fixed
 * reason that quotes nothing from the file.
 */
export function parseYaml(text: string): YamlResult {
  const doc = parseDocument(text, { uniqueKeys: true, prettyErrors: false });
  const duplicate = doc.errors.some((error) => error.code === "DUPLICATE_KEY");
  if (duplicate) return { ok: false, reason: "duplicate key" };
  if (doc.errors.length > 0) return { ok: false, reason: "not valid YAML" };
  let aliased = false;
  visit(doc, {
    Alias() {
      aliased = true;
      return visit.BREAK;
    },
  });
  if (aliased || isAlias(doc.contents)) return { ok: false, reason: "aliases are not allowed" };
  if (doc.directives.yaml.explicit) return { ok: false, reason: "YAML directives are not allowed" };
  const value: unknown = doc.toJS({ maxAliasCount: 0 });
  if (!isPlain(value)) return { ok: false, reason: "tagged values are not allowed" };
  if (depthOf(value) > LIMITS.depth) return { ok: false, reason: "nested deeper than 8 levels" };
  return { ok: true, value };
}
