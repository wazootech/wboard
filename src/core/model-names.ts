/**
 * The model names wboard records as having run (#397). The name comes from a person's own computer and the log is
 * permanent, so this is a list of what to keep: anything else, such as a key, a path or a cloud ARN, is dropped.
 */

/** NAME_MAX caps a recorded name, well above any real one. */
const NAME_MAX = 64;

/** FAMILIES is one pattern per known model family. Every agent's models are read by this one list. */
const FAMILIES: readonly RegExp[] = [
  // claude-opus-5-6[1m], claude-sonnet-4-5-20250929
  /^claude-(?:opus|sonnet|haiku|fable|mythos)(?:-\d{1,2}){1,2}(?:-\d{8})?(?:\[1m\])?$/,
  // claude-3-5-haiku-20241022
  /^claude-\d(?:-\d)?-(?:opus|sonnet|haiku)(?:-\d{8})?$/,
  // gpt-5.6-sol, gpt-5.1-codex-mini, gpt-4o-2024-11-20
  /^gpt-\d(?:\.\d{1,2})?o?(?:-(?:mini|nano|pro|codex|max|spark|turbo|sol|terra|luna))*(?:-\d{4}-\d{2}-\d{2})?$/,
  // o3, o4-mini
  /^o\d(?:-(?:mini|pro))?(?:-\d{4}-\d{2}-\d{2})?$/,
  /^codex-mini-latest$/,
];

/** knownModel says whether `name` names a model of a known family. */
export const knownModel = (name: string): boolean => name.length <= NAME_MAX && FAMILIES.some((f) => f.test(name));
