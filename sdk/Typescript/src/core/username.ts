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
// Literal patterns, one per script (no RegExp built from strings).
const SCRIPTS: { name: string; re: RegExp }[] = [
  { name: "Latin", re: /^\p{Script_Extensions=Latin}$/u },
  { name: "Greek", re: /^\p{Script_Extensions=Greek}$/u },
  { name: "Cyrillic", re: /^\p{Script_Extensions=Cyrillic}$/u },
  { name: "Armenian", re: /^\p{Script_Extensions=Armenian}$/u },
  { name: "Hebrew", re: /^\p{Script_Extensions=Hebrew}$/u },
  { name: "Arabic", re: /^\p{Script_Extensions=Arabic}$/u },
  { name: "Syriac", re: /^\p{Script_Extensions=Syriac}$/u },
  { name: "Thaana", re: /^\p{Script_Extensions=Thaana}$/u },
  { name: "Nko", re: /^\p{Script_Extensions=Nko}$/u },
  { name: "Devanagari", re: /^\p{Script_Extensions=Devanagari}$/u },
  { name: "Bengali", re: /^\p{Script_Extensions=Bengali}$/u },
  { name: "Gurmukhi", re: /^\p{Script_Extensions=Gurmukhi}$/u },
  { name: "Gujarati", re: /^\p{Script_Extensions=Gujarati}$/u },
  { name: "Oriya", re: /^\p{Script_Extensions=Oriya}$/u },
  { name: "Tamil", re: /^\p{Script_Extensions=Tamil}$/u },
  { name: "Telugu", re: /^\p{Script_Extensions=Telugu}$/u },
  { name: "Kannada", re: /^\p{Script_Extensions=Kannada}$/u },
  { name: "Malayalam", re: /^\p{Script_Extensions=Malayalam}$/u },
  { name: "Sinhala", re: /^\p{Script_Extensions=Sinhala}$/u },
  { name: "Thai", re: /^\p{Script_Extensions=Thai}$/u },
  { name: "Lao", re: /^\p{Script_Extensions=Lao}$/u },
  { name: "Tibetan", re: /^\p{Script_Extensions=Tibetan}$/u },
  { name: "Myanmar", re: /^\p{Script_Extensions=Myanmar}$/u },
  { name: "Georgian", re: /^\p{Script_Extensions=Georgian}$/u },
  { name: "Hangul", re: /^\p{Script_Extensions=Hangul}$/u },
  { name: "Ethiopic", re: /^\p{Script_Extensions=Ethiopic}$/u },
  { name: "Cherokee", re: /^\p{Script_Extensions=Cherokee}$/u },
  { name: "Canadian_Aboriginal", re: /^\p{Script_Extensions=Canadian_Aboriginal}$/u },
  { name: "Khmer", re: /^\p{Script_Extensions=Khmer}$/u },
  { name: "Mongolian", re: /^\p{Script_Extensions=Mongolian}$/u },
  { name: "Hiragana", re: /^\p{Script_Extensions=Hiragana}$/u },
  { name: "Katakana", re: /^\p{Script_Extensions=Katakana}$/u },
  { name: "Bopomofo", re: /^\p{Script_Extensions=Bopomofo}$/u },
  { name: "Han", re: /^\p{Script_Extensions=Han}$/u },
  { name: "Yi", re: /^\p{Script_Extensions=Yi}$/u },
  { name: "Tifinagh", re: /^\p{Script_Extensions=Tifinagh}$/u },
  { name: "Javanese", re: /^\p{Script_Extensions=Javanese}$/u },
  { name: "Balinese", re: /^\p{Script_Extensions=Balinese}$/u },
  { name: "Sundanese", re: /^\p{Script_Extensions=Sundanese}$/u },
  { name: "Vai", re: /^\p{Script_Extensions=Vai}$/u },
  { name: "Bamum", re: /^\p{Script_Extensions=Bamum}$/u },
  { name: "Adlam", re: /^\p{Script_Extensions=Adlam}$/u },
];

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
