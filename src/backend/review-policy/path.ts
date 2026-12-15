/**
 * Which changed paths the gate can read (#145). A path a glob might not see as written, or that a Windows or macOS
 * checkout might fold onto another file, goes to a person instead of being matched.
 */

/** MAX_PATH_LENGTH is the longest path the gate reads; a longer one goes to a person. */
export const MAX_PATH_LENGTH = 1024;

/** MAX_PATH_DEPTH is the most segments a path the gate reads may have. */
export const MAX_PATH_DEPTH = 64;

// oxlint-disable-next-line no-control-regex -- control characters are exactly what this refuses
const ODD_CHAR = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\\:]|\p{Cf}|\p{Default_Ignorable_Code_Point}/u;

/** SHORT_NAME is a Windows 8.3 short name, such as `GITHUB~1` or `packag~1.jso`. */
const SHORT_NAME = /~\d/;

const NON_ASCII = /[\u0080-\u{10ffff}]/gu;
const single = (text: string): boolean => Array.from(text).length === 1;

/** foldsToOne is true when a character's case forms are each one character, so case folding cannot merge names. */
function foldsToOne(char: string): boolean {
  return single(char.toUpperCase()) && single(char.toLowerCase()) && single(char.toLowerCase().toUpperCase());
}

/**
 * unsafePath is true for a path a glob might not see as written, or that a checkout might fold onto another file:
 * empty, too long or deep, absolute, padded with whitespace, not in Unicode NFC, holding an empty segment (`//`), a segment
 * that ends in a dot or a space (`.`, `..`, `package.json.`), a Windows short name (`GITHUB~1`), a character whose case
 * forms are not one character (`ß`, `ﬆ`), a C0 or C1 control character, a format or default-ignorable character such
 * as a zero-width space or a variation selector, a `:` (an NTFS stream) or a backslash. The gate sends such a pull
 * request to a person.
 */
export function unsafePath(path: unknown): boolean {
  if (typeof path !== "string" || path.length > MAX_PATH_LENGTH) return true;
  if (path.trim() !== path || path.normalize("NFC") !== path || ODD_CHAR.test(path)) return true;
  if (!(path.match(NON_ASCII) ?? []).every(foldsToOne)) return true;
  const segments = path.split("/");
  if (segments.length > MAX_PATH_DEPTH) return true;
  return segments.some((segment) => segment === "" || /[.\s]$/u.test(segment) || SHORT_NAME.test(segment));
}
