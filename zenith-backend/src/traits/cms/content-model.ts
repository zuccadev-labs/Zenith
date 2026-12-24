/**
 * @module @zenith/traits/cms/content-model
 *
 * Content types and entry content of the `cms` piece. Pure functions: what a type may declare, which values its
 * fields take, how a language is resolved, and what of a published entry the public API may filter and order by.
 *
 * The field vocabulary is the one of custom objects ({@link FieldType}, traits/metadata), plus `File`. Entries are not
 * stored in the class a custom object creates: that class is a Parse class, readable through `/classes` with its CLP,
 * and a CMS entry holds a draft next to its published version.
 */
import { ZenithErrors } from "../../core/errors.ts";
import type { FieldType, MetaField } from "../metadata/metadata.trait.ts";

/** The field types a content type can use. */
export const CMS_FIELD_TYPES = [
  "String",
  "Text",
  "RichText",
  "Number",
  "Boolean",
  "Date",
  "DateTime",
  "Email",
  "URL",
  "JSON",
  "Select",
  "MultiSelect",
  "Array",
  "Pointer",
  "Relation",
  "File",
] as const satisfies ReadonlyArray<FieldType | "File">;

/** One of {@link CMS_FIELD_TYPES}. */
export type CmsFieldType = typeof CMS_FIELD_TYPES[number];

/** A field of a content type: a custom object's field, plus what only content needs. */
export interface CmsField
  extends Pick<MetaField, "name" | "label" | "description" | "required" | "options"> {
  /** What the field holds. */
  type: CmsFieldType;
  /** One value per language of the type. */
  localized?: boolean;
  /** Editors only: the public API never returns it, and never filters or orders by it. */
  private?: boolean;
  /** String and Text: the longest value. */
  maxLength?: number;
  /** Pointer and Relation: the name of the content type they point to. */
  targetClass?: string;
}

/** A content type, as `_CmsType` stores it. */
export interface CmsType {
  /** Its name, used in the API (`blog-post`). */
  name: string;
  label?: string;
  description?: string;
  fields: CmsField[];
  /** Its languages; the first one is not special, `defaultLocale` is. */
  locales: string[];
  /** The language a missing translation falls back to. */
  defaultLocale: string;
  /** Whether the public API serves its published entries. Off unless declared. */
  public: boolean;
  /** At most one entry (per customer), such as the settings of a site. */
  singleton: boolean;
  /** Whether its entries have a slug. */
  slug: boolean;
  /** The String field a missing slug is made from. */
  slugFrom?: string;
}

/** What an entry holds: fields by name (a localized one, by language) and a slug per language. */
export interface CmsContent {
  fields: Record<string, unknown>;
  slugs: Record<string, string>;
}

export const MAX_TYPES = 200;
export const MAX_FIELDS = 100;
export const MAX_LOCALES = 12;
/** Largest content of one entry, as JSON, every language included. */
export const MAX_CONTENT_BYTES = 256 * 1024;
/** Longest String value: every String can be filtered and ordered by. */
export const MAX_STRING = 1_000;
export const MAX_TEXT = 100_000;
/** Items of a Relation, an Array or a MultiSelect. */
export const MAX_ITEMS = 100;
const MAX_JSON_DEPTH = 32;

export const TYPE_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const LOCALE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/;
export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const MAX_SLUG = 128;
export const ENTRY_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Names the public answer or its filters already use. */
const RESERVED = new Set(["objectId", "createdAt", "updatedAt", "publishedAt", "slug", "ACL"]);

const bad = (m: string) => ZenithErrors.validationFailed(m);
const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const own = (o: Record<string, unknown>, k: string): unknown =>
  Object.hasOwn(o, k) ? o[k] : undefined;

const optionalText = (what: string, v: unknown, max: number): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || v.length > max) {
    throw bad(`${what}: text of at most ${max} characters.`);
  }
  return v;
};
const optionalBool = (what: string, v: unknown): boolean => {
  if (v === undefined || v === null) return false;
  if (typeof v !== "boolean") throw bad(`${what}: true or false.`);
  return v;
};
const onlyKeys = (what: string, o: Record<string, unknown>, allowed: readonly string[]) => {
  const extra = Object.keys(o).find((k) => !allowed.includes(k));
  if (extra !== undefined) throw bad(`${what}: ${JSON.stringify(extra)} cannot be set.`);
};

// ─── Types ───────────────────────────────────────────────────────────────────

function parseField(raw: unknown): CmsField {
  if (!isObject(raw)) throw bad("fields: a list of { name, type, … }.");
  const name = raw.name;
  if (typeof name !== "string" || !FIELD_NAME.test(name) || RESERVED.has(name)) {
    throw bad(`fields: ${JSON.stringify(name)} is not a valid field name.`);
  }
  onlyKeys(`Field ${name}`, raw, [
    "name",
    "type",
    "label",
    "description",
    "required",
    "options",
    "localized",
    "private",
    "maxLength",
    "targetClass",
  ]);
  const type = raw.type as CmsFieldType;
  if (!CMS_FIELD_TYPES.includes(type)) {
    throw bad(`Field ${name}: type must be one of ${CMS_FIELD_TYPES.join(", ")}.`);
  }
  const f: CmsField = { name, type };
  const label = optionalText(`Field ${name}: label`, raw.label, 200);
  const description = optionalText(`Field ${name}: description`, raw.description, 1000);
  if (label) f.label = label;
  if (description) f.description = description;
  if (optionalBool(`Field ${name}: required`, raw.required)) f.required = true;
  if (optionalBool(`Field ${name}: localized`, raw.localized)) f.localized = true;
  if (optionalBool(`Field ${name}: private`, raw.private)) f.private = true;
  if (type === "Select" || type === "MultiSelect") {
    const list = raw.options;
    if (!Array.isArray(list) || !list.length || list.length > 200) {
      throw bad(`Field ${name}: options needs 1 to 200 of { value, label? }.`);
    }
    f.options = list.map((o) => {
      const value = isObject(o) ? o.value : o;
      if (typeof value !== "string" || !value || value.length > 200) {
        throw bad(`Field ${name}: an option's value is a text of 1 to 200 characters.`);
      }
      const l = isObject(o) ? optionalText(`Field ${name}: option label`, o.label, 200) : undefined;
      return { value, label: l ?? value };
    });
  } else if (raw.options !== undefined) throw bad(`Field ${name}: ${type} takes no options.`);
  if (type === "Pointer" || type === "Relation") {
    if (typeof raw.targetClass !== "string" || !TYPE_NAME.test(raw.targetClass)) {
      throw bad(`Field ${name}: targetClass is the content type it points to.`);
    }
    f.targetClass = raw.targetClass;
  } else if (raw.targetClass !== undefined) {
    throw bad(`Field ${name}: ${type} takes no targetClass.`);
  }
  if (raw.maxLength !== undefined) {
    const max = type === "String" ? MAX_STRING : type === "Text" ? MAX_TEXT : 0;
    const n = raw.maxLength;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > max) {
      throw bad(`Field ${name}: maxLength is 1 to ${max || "… (String and Text only)"}.`);
    }
    f.maxLength = n;
  }
  return f;
}

/** A content type from an editor's body, checked; `name` when the path gives it. */
export function parseType(body: unknown, name?: string): CmsType {
  if (!isObject(body)) throw bad("The body must be a JSON object.");
  onlyKeys("Content type", body, [
    "name",
    "label",
    "description",
    "fields",
    "locales",
    "defaultLocale",
    "public",
    "singleton",
    "slug",
    "slugFrom",
    "rev",
  ]);
  const n = name ?? body.name;
  if (typeof n !== "string" || n.length > 64 || !TYPE_NAME.test(n)) {
    throw bad("name: lowercase letters, digits and hyphens, at most 64 (blog-post).");
  }
  if (name !== undefined && body.name !== undefined && body.name !== name) {
    throw bad("name: a content type cannot be renamed.");
  }
  if (!Array.isArray(body.fields) || !body.fields.length || body.fields.length > MAX_FIELDS) {
    throw bad(`fields: 1 to ${MAX_FIELDS} fields.`);
  }
  const fields = body.fields.map(parseField);
  if (new Set(fields.map((f) => f.name)).size !== fields.length) {
    throw bad("fields: two fields have the same name.");
  }
  const locales = body.locales ?? ["es"];
  if (
    !Array.isArray(locales) || !locales.length || locales.length > MAX_LOCALES ||
    new Set(locales).size !== locales.length ||
    !locales.every((l) => typeof l === "string" && LOCALE.test(l))
  ) throw bad(`locales: 1 to ${MAX_LOCALES} different language codes (es, en, pt-BR).`);
  const defaultLocale = body.defaultLocale ?? locales[0];
  if (!locales.includes(defaultLocale)) throw bad("defaultLocale: one of locales.");
  const singleton = optionalBool("singleton", body.singleton);
  const slug = body.slug === undefined ? !singleton : optionalBool("slug", body.slug);
  const out: CmsType = {
    name: n,
    fields,
    locales,
    defaultLocale: defaultLocale as string,
    public: optionalBool("public", body.public),
    singleton,
    slug,
  };
  const label = optionalText("label", body.label, 200);
  const description = optionalText("description", body.description, 1000);
  if (label) out.label = label;
  if (description) out.description = description;
  if (body.slugFrom !== undefined && body.slugFrom !== null) {
    const from = fields.find((f) => f.name === body.slugFrom);
    // A slug is public: made from a private field, it would publish it.
    if (!slug || from?.type !== "String" || from.private) {
      throw bad("slugFrom: a String field that is not private, on a type with slugs.");
    }
    out.slugFrom = from.name;
  }
  return out;
}

/** Why `next` cannot replace `prev` while the type has entries, if it cannot. */
export function typeChangeRefusal(prev: CmsType, next: CmsType): string | undefined {
  for (const f of next.fields) {
    const was = prev.fields.find((x) => x.name === f.name);
    if (!was) continue;
    if (was.type !== f.type || !!was.localized !== !!f.localized) {
      return `Field ${f.name}: its type and localized cannot change while the type has entries.`;
    }
    if (was.targetClass !== f.targetClass) {
      return `Field ${f.name}: its targetClass cannot change while the type has entries.`;
    }
  }
  if (prev.singleton !== next.singleton || prev.slug !== next.slug) {
    return "singleton and slug cannot change while the type has entries.";
  }
  if (!next.locales.includes(prev.defaultLocale) || prev.defaultLocale !== next.defaultLocale) {
    return "defaultLocale cannot change while the type has entries.";
  }
  return undefined;
}

// ─── Values ──────────────────────────────────────────────────────────────────

function jsonDepth(what: string, v: unknown, depth = 0): void {
  if (depth > MAX_JSON_DEPTH) throw bad(`${what} is nested too deeply.`);
  if (v && typeof v === "object") {
    for (const x of Object.values(v)) {
      jsonDepth(what, x, depth + 1);
    }
  }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$/;
const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,253}$/;

/** An ISO instant with zone, as the engine stores it (UTC), or undefined. */
export function instantOf(v: unknown): string | undefined {
  if (typeof v !== "string" || !INSTANT.test(v)) return undefined;
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : new Date(t).toISOString();
}

const isDay = (v: string) => {
  if (!DAY.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
};

/** An http(s) URL only: a `javascript:` link in published content would run in the reader's page. */
function httpUrl(v: string): boolean {
  // deno-lint-ignore no-control-regex
  if (/[\x00-\x20\x7f\\]/.test(v) || !/^https?:\/\/[^/]/i.test(v)) return false;
  return URL.canParse(v);
}

const entryId = (v: unknown): string | undefined => {
  const id = isObject(v) && v.__type === "Pointer" ? v.objectId : v;
  return typeof id === "string" && ENTRY_ID.test(id) ? id : undefined;
};

const list = (what: string, v: unknown): unknown[] => {
  if (!Array.isArray(v) || v.length > MAX_ITEMS) {
    throw bad(`${what}: a list of at most ${MAX_ITEMS}.`);
  }
  return v;
};

/** One value of `f`, checked and in its stored form; throws 142. Never null. */
export function checkValue(f: CmsField, v: unknown): unknown {
  const text = (max: number) => {
    if (typeof v !== "string" || v.length > max) {
      throw bad(`${f.name}: a text of at most ${max} characters.`);
    }
    return v;
  };
  switch (f.type) {
    case "String":
      return text(f.maxLength ?? MAX_STRING);
    case "Text":
      return text(f.maxLength ?? MAX_TEXT);
    case "RichText":
    case "JSON":
      jsonDepth(f.name, v);
      return v;
    case "Number":
      if (typeof v !== "number" || !Number.isFinite(v)) throw bad(`${f.name}: a number.`);
      return v;
    case "Boolean":
      if (typeof v !== "boolean") throw bad(`${f.name}: true or false.`);
      return v;
    case "Date":
      if (typeof v !== "string" || !isDay(v)) throw bad(`${f.name}: a date, YYYY-MM-DD.`);
      return v;
    case "DateTime": {
      const at = instantOf(v);
      if (!at) throw bad(`${f.name}: an ISO 8601 date and time with zone.`);
      return at;
    }
    case "Email":
      if (typeof v !== "string" || !EMAIL.test(v)) throw bad(`${f.name}: an email address.`);
      return v;
    case "URL":
      if (typeof v !== "string" || v.length > MAX_STRING || !httpUrl(v)) {
        throw bad(`${f.name}: an http(s) URL.`);
      }
      return v;
    case "Select":
      if (!f.options!.some((o) => o.value === v)) throw bad(`${f.name}: one of its options.`);
      return v;
    case "MultiSelect": {
      const all = list(f.name, v);
      if (!all.every((x) => f.options!.some((o) => o.value === x))) {
        throw bad(`${f.name}: values of its options.`);
      }
      return [...new Set(all)];
    }
    case "Array": {
      const all = list(f.name, v);
      if (!all.every((x) => typeof x === "string" && x.length > 0 && x.length <= 200)) {
        throw bad(`${f.name}: texts of 1 to 200 characters.`);
      }
      return [...new Set(all)];
    }
    case "Pointer": {
      const id = entryId(v);
      if (!id) throw bad(`${f.name}: the objectId of an entry.`);
      return id;
    }
    case "Relation": {
      const ids = list(f.name, v).map(entryId);
      if (ids.some((x) => !x)) throw bad(`${f.name}: a list of entry objectIds.`);
      return [...new Set(ids)];
    }
    case "File":
      if (!isObject(v) || v.__type !== "File" || typeof v.name !== "string" || !v.name) {
        throw bad(`${f.name}: a file, { "__type": "File", "name": … }.`);
      }
      if (v.name.length > 300) throw bad(`${f.name}: the file's name is too long.`);
      return { __type: "File", name: v.name }; // the url is signed on each read, never stored
  }
}

const valid = (f: CmsField, v: unknown): unknown => {
  if (v === undefined || v === null) return undefined;
  try {
    return checkValue(f, v);
  } catch (_e) {
    return undefined; // a value from before the type changed
  }
};

/**
 * `content` with an editor's change applied and checked. A field it does not name stays; `null` clears one, and a
 * localized field takes `{ <language>: value | null }`. A field the type does not declare is a 142.
 */
export function editContent(
  type: CmsType,
  content: CmsContent,
  change: { fields?: unknown; slug?: unknown },
): CmsContent {
  const fields = { ...content.fields };
  if (change.fields !== undefined) {
    if (!isObject(change.fields)) throw bad("fields: an object.");
    for (const [name, v] of Object.entries(change.fields)) {
      const f = type.fields.find((x) => x.name === name);
      if (!f) throw bad(`${type.name} has no field ${JSON.stringify(name)}.`);
      if (v === null) {
        delete fields[name];
      } else if (f.localized) {
        if (!isObject(v)) throw bad(`${name}: one value per language, { "es": … }.`);
        const was = own(fields, name);
        const all: Record<string, unknown> = isObject(was) ? { ...was } : {};
        for (const [locale, x] of Object.entries(v)) {
          if (!type.locales.includes(locale)) {
            throw bad(`${name}: ${JSON.stringify(locale)} is not a language of ${type.name}.`);
          }
          if (x === null) delete all[locale];
          else all[locale] = checkValue(f, x);
        }
        fields[name] = all;
      } else fields[name] = checkValue(f, v);
    }
  }
  let slugs = { ...content.slugs };
  if (change.slug !== undefined) {
    if (!type.slug) throw bad(`${type.name} has no slugs.`);
    if (change.slug === null) slugs = {};
    else {
      const given = typeof change.slug === "string"
        ? { [type.defaultLocale]: change.slug }
        : change.slug;
      if (!isObject(given)) throw bad("slug: a text, or one per language.");
      for (const [locale, s] of Object.entries(given)) {
        if (!type.locales.includes(locale)) {
          throw bad(`slug: ${JSON.stringify(locale)} is not a language of ${type.name}.`);
        }
        if (s === null) delete slugs[locale];
        else if (typeof s !== "string" || s.length > MAX_SLUG || !SLUG.test(s)) {
          throw bad(
            `slug: lowercase letters, digits and hyphens, at most ${MAX_SLUG} (my-first-post).`,
          );
        } else slugs[locale] = s;
      }
    }
  }
  const out = { fields, slugs };
  if (new TextEncoder().encode(JSON.stringify(out)).length > MAX_CONTENT_BYTES) {
    throw bad(`An entry holds at most ${MAX_CONTENT_BYTES} bytes, every language included.`);
  }
  return out;
}

/** A slug from a title: `¡Hola, Canción!` → `hola-cancion`. */
export const slugify = (s: string): string =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-")
    .slice(0, MAX_SLUG).replace(/^-+|-+$/g, "");

/** `content` with the slugs it lacks made from `slugFrom`. A slug already there never changes by itself. */
export function withSlugs(type: CmsType, content: CmsContent): CmsContent {
  const f = type.slug ? type.fields.find((x) => x.name === type.slugFrom) : undefined;
  if (!f) return content;
  const slugs = { ...content.slugs };
  for (const locale of f.localized ? type.locales : [type.defaultLocale]) {
    if (slugs[locale]) continue;
    const v = own(content.fields, f.name);
    const text = f.localized ? (isObject(v) ? own(v, locale) : undefined) : v;
    const s = typeof text === "string" ? slugify(text) : "";
    if (s) slugs[locale] = s;
  }
  return { ...content, slugs };
}

/** `content` without what the type no longer declares or accepts (restoring an old version). */
export function fitContent(type: CmsType, content: CmsContent): CmsContent {
  const fields: Record<string, unknown> = {};
  for (const f of type.fields) {
    const v = own(content.fields, f.name);
    if (f.localized) {
      if (!isObject(v)) continue;
      const all: Record<string, unknown> = {};
      for (const l of type.locales) {
        const x = valid(f, own(v, l));
        if (x !== undefined) all[l] = x;
      }
      fields[f.name] = all;
    } else {
      const x = valid(f, v);
      if (x !== undefined) fields[f.name] = x;
    }
  }
  const slugs = type.slug
    ? Object.fromEntries(Object.entries(content.slugs).filter(([l]) => type.locales.includes(l)))
    : {};
  return { fields, slugs };
}

/** Why `content` cannot be published, if it cannot: a required field or the slug missing in the default language. */
export function publishRefusal(type: CmsType, content: CmsContent): string | undefined {
  const values = resolveFields(type, content, type.defaultLocale, true);
  const empty = (v: unknown) => v === undefined || v === "" || (Array.isArray(v) && !v.length);
  const missing = type.fields.filter((f) => f.required && empty(values[f.name])).map((f) => f.name);
  if (missing.length) return `Required in ${type.defaultLocale}: ${missing.join(", ")}.`;
  if (type.slug && !content.slugs[type.defaultLocale]) {
    return `A slug is required in ${type.defaultLocale}.`;
  }
  return undefined;
}

// ─── Reading ─────────────────────────────────────────────────────────────────

/** The language served for `asked`: itself, its base language (`es-MX` → `es`), or the type's default. */
export function localeFor(type: CmsType, asked: string | null | undefined): string {
  if (!asked) return type.defaultLocale;
  if (type.locales.includes(asked)) return asked;
  const base = asked.split("-")[0];
  return type.locales.includes(base) ? base : type.defaultLocale;
}

/**
 * The fields in one language, a missing translation falling back to the default one. Reads by the type as it is now:
 * a field that was removed, or a value it no longer accepts, is left out. `withPrivate` is for editors only.
 */
export function resolveFields(
  type: CmsType,
  content: CmsContent,
  locale: string,
  withPrivate: boolean,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of type.fields) {
    if (f.private && !withPrivate) continue;
    const v = own(content.fields, f.name);
    const x = f.localized
      ? isObject(v) ? valid(f, own(v, locale)) ?? valid(f, own(v, type.defaultLocale)) : undefined
      : valid(f, v);
    if (x !== undefined) out[f.name] = x;
  }
  return out;
}

/** The slug that serves the entry in each language. */
export function pathsOf(type: CmsType, content: CmsContent): Record<string, string> {
  const out: Record<string, string> = {};
  if (!type.slug) return out;
  for (const l of type.locales) {
    const s = content.slugs[l] ?? content.slugs[type.defaultLocale];
    if (s) out[l] = s;
  }
  return out;
}

/** Field types the public API filters by. */
const FILTERABLE = new Set<CmsFieldType>([
  "String",
  "Number",
  "Boolean",
  "Date",
  "DateTime",
  "Email",
  "URL",
  "Select",
  "MultiSelect",
  "Array",
  "Pointer",
  "Relation",
]);

/** Whether the public API may filter by `f`: never a private field. */
export const isFilterable = (f: CmsField): boolean => !f.private && FILTERABLE.has(f.type);

/** What a published entry is filtered and ordered by, per language and with fallbacks. No private field enters it. */
export function indexOf(
  type: CmsType,
  content: CmsContent,
): Record<string, Record<string, unknown>> {
  const names = new Set(type.fields.filter(isFilterable).map((f) => f.name));
  return Object.fromEntries(type.locales.map((l) => [
    l,
    Object.fromEntries(
      Object.entries(resolveFields(type, content, l, false)).filter(([k]) => names.has(k)),
    ),
  ]));
}
