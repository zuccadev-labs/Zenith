/**
 * @module @zenith/traits/cms/content-search
 *
 * Text search of the CMS: the words of an entry, stored next to it and indexed, so a search is a range of an index
 * and never a scan of the texts. Each word asked for must start a word of the entry (`canc` finds `Canción`), in any
 * order and without accents or capitals. It says which entries match, not which matches best.
 *
 * The public search only knows the words of `pub.words`: published, of public fields, in the language asked for (with
 * the same fallback as the fields). Editors search the words of the draft, private fields included, in every language.
 */
import { ZenithErrors } from "../../core/errors.ts";
import { type CmsContent, type CmsType, resolveFields } from "./content-model.ts";

/** Different words kept per entry and language. */
export const MAX_WORDS = 5_000;
const MAX_WORD = 40;
const MAX_QUERY = 200;
const MAX_QUERY_WORDS = 8;

const SEARCHED = new Set(["String", "Text", "RichText", "Array", "Email", "URL"]);
/** Where the editors in use keep what a person reads (ProseMirror, Slate, Lexical, Editor.js, Quill). */
const TEXT_KEYS = new Set(["text", "insert", "caption", "code", "alt", "title"]);

const segmenters = new Map<string, Intl.Segmenter>();
const segmenter = (locale: string): Intl.Segmenter => {
  let s = segmenters.get(locale);
  if (!s) {
    try {
      s = new Intl.Segmenter(locale, { granularity: "word" });
    } catch (_e) {
      s = new Intl.Segmenter(undefined, { granularity: "word" });
    }
    segmenters.set(locale, s);
  }
  return s;
};

/** The words of `text`, without accents or capitals, each once, up to `max`. */
export function wordsIn(text: string, locale: string, max = MAX_WORDS): string[] {
  const out = new Set<string>();
  for (const { segment, isWordLike } of segmenter(locale).segment(text)) {
    if (!isWordLike) continue;
    const plain = segment.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    for (const w of plain.split(/[^\p{L}\p{N}]+/u)) {
      if (w) out.add(w.slice(0, MAX_WORD));
      if (out.size >= max) return [...out];
    }
  }
  return [...out];
}

/** What a person reads in a field's value. */
function textOf(value: unknown, rich: boolean, out: string[], depth = 0): void {
  if (typeof value === "string") {
    if (!rich) out.push(value);
  } else if (Array.isArray(value)) {
    for (const x of value) {
      if (typeof x === "string") out.push(x);
      else if (depth < 50) textOf(x, rich, out, depth + 1);
    }
  } else if (value && typeof value === "object" && depth < 50) {
    for (const [k, x] of Object.entries(value)) {
      if (typeof x !== "string") textOf(x, rich, out, depth + 1);
      // Editor.js keeps inline HTML in its texts.
      else if (TEXT_KEYS.has(k)) out.push(x.replace(/<[^>]{0,500}>/g, " "));
    }
  }
}

function wordsOf(type: CmsType, content: CmsContent, locale: string, withPrivate: boolean) {
  const values = resolveFields(type, content, locale, withPrivate);
  const texts: string[] = [];
  for (const f of type.fields) {
    if (!SEARCHED.has(f.type) || values[f.name] === undefined) continue;
    const v = values[f.name];
    // A RichText that is a plain text is read as one.
    textOf(v, f.type === "RichText" && typeof v !== "string", texts);
  }
  return wordsIn(texts.join("\n"), locale);
}

/** The words the public finds a published entry by: `<language>:<word>`. */
export const publicWords = (type: CmsType, content: CmsContent): string[] =>
  type.locales.flatMap((l) => wordsOf(type, content, l, false).map((w) => `${l}:${w}`));

/** The words editors find a draft by, in any language. */
export const draftWords = (type: CmsType, content: CmsContent): string[] => [
  ...new Set(type.locales.flatMap((l) => wordsOf(type, content, l, true))),
];

/** The conditions of a search (`q`) on `field`; none for an empty one. */
export function searchFilter(
  q: string | null,
  field: string,
  locale?: string,
): Record<string, unknown>[] {
  const text = (q ?? "").trim();
  if (!text) return [];
  if (text.length > MAX_QUERY) {
    throw ZenithErrors.invalidQuery(`q: at most ${MAX_QUERY} characters.`);
  }
  const words = wordsIn(text, locale ?? "und", MAX_QUERY_WORDS + 1);
  if (words.length > MAX_QUERY_WORDS) {
    throw ZenithErrors.invalidQuery(`q: at most ${MAX_QUERY_WORDS} words.`);
  }
  if (!words.length) throw ZenithErrors.invalidQuery("q: at least one letter or digit.");
  // Letters and digits only, so nothing of the client's is an operator of the expression.
  const own = locale ? `${locale}:` : "";
  return words.map((w) => ({ [field]: { $regex: `^${own}${w}` } }));
}
