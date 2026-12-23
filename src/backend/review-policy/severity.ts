/**
 * Whether a reviewer's text can be trusted to hold no severity word (#140, #170). Every check here only adds a stop: a
 * doubted MERGE goes to a person, and nothing here can turn a finding into less.
 */

/** TEXT_MAX is the longest review wboard reads, in characters; normalizing a longer one could take seconds. */
export const TEXT_MAX = 100_000;

/** MARKS is more combining marks in a row than any language writes; sorting a long run takes quadratic time. */
const MARKS = /[\p{M}\uff9e\uff9f]{31}/u;

/** INVISIBLE is a format or default-ignorable character, such as a zero-width space, that could split a word. */
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/** tooLong is true for a review wboard does not normalize at all, so it must never read it in part. */
export const tooLong = (text: string): boolean => text.length > TEXT_MAX || MARKS.test(text.replace(INVISIBLE, ""));

/**
 * plain folds text to the form the severity check reads: NFKC, so fullwidth or styled letters read as plain ones, with
 * every zero-width and other invisible character removed, so `BLO\u200bCKING` reads as `BLOCKING` (#140).
 */
export const plain = (text: string): string => text.normalize("NFKC").replace(INVISIBLE, "");

/**
 * SEVERE is any severity word, in any case and inside any markup, as in `(blocker)`, `| major |`, `Severity: major`
 * or `<b>BLOCKING:</b>`. Any such word in a MERGE review's findings refuses the MERGE, even `blocker: none`.
 */
const SEVERE = /block(?:er|ing)|critical|sever(?:e|ity)|major|must[\W_]*fix|do(?:[\W_]*not|n['’]?t)[\W_]*merge/i;

/**
 * SHAPES gives, for each letter the severity words use, the letters of any script drawn like it: Cyrillic, Greek,
 * Armenian, Cherokee, small capitals and struck letters. A word made only of these is read as the Latin word it shows.
 */
const SHAPES: Record<string, string> = {
  a: "аАαΑɑᴀᎪ",
  b: "ЬьВвΒʙᏴ",
  c: "сСϲϹᴄᏟ",
  d: "ԁᴅᎠ",
  e: "еЕєεΕᴇᎬ",
  f: "ꜰғ",
  g: "ɡɢᏀ",
  i: "іІιΙɪıᎥ",
  j: "јЈϳᴊᎫ",
  k: "кКκΚᴋᏦ",
  l: "ӏӀʟłŁᏞ",
  m: "мМΜᴍᎷ",
  n: "пηΝɴո",
  o: "оОοΟօՕøØᴏ",
  r: "гʀᴦᎡ",
  s: "ѕЅꜱᏚ",
  t: "тТτΤᴛᎢ",
  u: "υսՍᴜ",
  v: "νѵᴠᏙ",
  x: "хХχΧ",
  y: "уУγΥʏᎩ",
};
const SHAPE = new Map(Object.entries(SHAPES).flatMap(([latin, shapes]) => [...shapes].map((s) => [s, latin] as const)));

/** MARKUP is what can split a word on the page without showing: emphasis and code marks, and HTML tags and comments. */
const MARKUP = /<!--.*?-->|<\/?[A-Za-z][^<>]*>|[*_`~]+/g;

/** LOOKALIKE are scripts with letters drawn like Latin ones, such as a Cyrillic \u043e for an o. */
const LOOKALIKE = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}]/u;

/** mixed is true for a word mixing Latin letters with look-alike ones; `\u03bc`, as in microseconds, is allowed. */
const mixed = (word: string) => /\p{Script=Latin}/u.test(word) && LOOKALIKE.test(word.replace(/\u03bc/g, ""));

/**
 * doubt says why a line of findings cannot pass in a MERGE, or undefined when it can: it holds a severity word, as
 * written, once its markup is gone or its look-alike letters are read as Latin, or a word that mixes scripts.
 */
export function doubt(line: string): "a severity word" | "a look-alike or split word" | undefined {
  const folded = plain(line).normalize("NFD").replace(/\p{M}/gu, "");
  if (SEVERE.test(folded)) return "a severity word";
  const shown = Array.from(folded.replace(MARKUP, ""), (letter) => SHAPE.get(letter) ?? letter).join("");
  if (SEVERE.test(shown) || (folded.match(/\p{L}+/gu) ?? []).some(mixed)) return "a look-alike or split word";
  return undefined;
}
