/**
 * User names as the server's engine-auth (0.1.14+) accepts them, checked in the client before sending: RFC 8265
 * (PRECIS) `UsernameCasePreserved` for the form shown and `UsernameCaseMapped` for the comparison key, plus its own
 * rule: 3 to 64 characters, each a letter, a mark, a digit, `.`, `_` or `-` (never `@`), in a single script (UTS #39:
 * `juan` or `хуан`, never Latin mixed with Cyrillic). Japanese may mix Han, Hiragana and Katakana; Korean, Han and
 * Hangul.
 *
 * It is a convenience for forms: the server always checks again and has the last word. It approximates parts of
 * PRECIS (the Bidi rule is not checked) and of UTS #39 (the identifier profile is approximated by "letters, marks
 * and decimal digits without a compatibility form"), so a rare name it accepts may still be refused by the server;
 * every case in engine-auth's shared vectors gives the same answer here.
 */

/** Why a name is refused: engine-auth's codes, the `reason` of the server's 142. */
export type ZenithUsernameRefusal = "username_length" | "username_character" | "username_mixed_script";

/** The result of {@link validateUsername}. */
export type ZenithUsernameCheck =
  | { ok: true; display: string; key: string }
  | { ok: false; error: ZenithUsernameRefusal };

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 64;

// PRECIS IdentifierClass: LetterDigits (Ll, Lu, Lo, Lm, Mn, Mc, Nd) and printable ASCII.
const LETTER_DIGIT = /^[\p{Ll}\p{Lu}\p{Lo}\p{Lm}\p{Mn}\p{Mc}\p{Nd}]$/u;
const SEPARATOR = /^[._-]$/;
const COMMON = /^[\p{Script=Common}\p{Script=Inherited}]$/u;

// Scripts told apart for the single-script rule; a letter of another script counts as one unknown script.
const SCRIPTS = [
  "Latin", "Greek", "Cyrillic", "Armenian", "Hebrew", "Arabic", "Syriac", "Thaana", "Nko", "Devanagari", "Bengali",
  "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala", "Thai", "Lao", "Tibetan",
  "Myanmar", "Georgian", "Hangul", "Ethiopic", "Cherokee", "Canadian_Aboriginal", "Khmer", "Mongolian", "Hiragana",
  "Katakana", "Bopomofo", "Han", "Yi", "Tifinagh", "Javanese", "Balinese", "Sundanese", "Vai", "Bamum", "Adlam",
].map((name) => ({ name, re: new RegExp(`^\\p{Script_Extensions=${name}}$`, "u") }));

// UTS #39 augmented script sets: Han writes Japanese (Jpan), Korean (Kore) and Chinese with Bopomofo (Hanb).
const AUGMENT: Record<string, string[]> = {
  Han: ["Jpan", "Kore", "Hanb"],
  Hiragana: ["Jpan"],
  Katakana: ["Jpan"],
  Hangul: ["Kore"],
  Bopomofo: ["Hanb"],
};

/** Fullwidth and halfwidth forms to their usual width (PRECIS width mapping), then NFC. */
function widthMapped(s: string): string {
  return s.replace(/[　＀-￯]/g, (c) => c.normalize("NFKC")).normalize("NFC");
}

/** A PRECIS IdentifierClass character: a letter, mark or decimal digit without a compatibility form, or ASCII. */
function precisAllowed(c: string): boolean {
  const cp = c.codePointAt(0)!;
  if (cp >= 0x21 && cp <= 0x7e) return true;
  return LETTER_DIGIT.test(c) && c.normalize("NFKC") === c;
}

function allowed(c: string): boolean {
  return SEPARATOR.test(c) || LETTER_DIGIT.test(c);
}

function singleScript(chars: string[]): boolean {
  let common: Set<string> | null = null;
  for (const c of chars) {
    if (COMMON.test(c)) continue;
    const set = new Set<string>();
    for (const s of SCRIPTS) {
      if (s.re.test(c)) {
        set.add(s.name);
        for (const a of AUGMENT[s.name] ?? []) set.add(a);
      }
    }
    if (!set.size) set.add("Unknown");
    common = common ? new Set([...(common as Set<string>)].filter((x) => set.has(x))) : set;
    if (!common.size) return false;
  }
  return true;
}

/**
 * Whether `raw` is a user name engine-auth accepts, and if so how it is stored (`display`) and compared (`key`:
 * `Pérez` and `pérez` are the same name). Spaces around it are dropped, as the server does.
 */
export function validateUsername(raw: string): ZenithUsernameCheck {
  const display = widthMapped(String(raw ?? "").trim());
  const chars = [...display];
  if (!chars.length || !chars.every(precisAllowed)) return { ok: false, error: "username_character" };
  if (chars.length < USERNAME_MIN || chars.length > USERNAME_MAX) return { ok: false, error: "username_length" };
  if (!chars.every(allowed)) return { ok: false, error: "username_character" };
  if (!singleScript(chars)) return { ok: false, error: "username_mixed_script" };
  return { ok: true, display, key: display.toLowerCase().normalize("NFC") };
}
