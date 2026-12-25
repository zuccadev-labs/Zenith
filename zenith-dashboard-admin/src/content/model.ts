/** What the content of the business is made of, as Zenith's `cms` piece keeps it, and what a person has not saved yet. */
import { atom } from "jotai";
import { ApiError } from "@core/api/client";
import { resourceAtom } from "@core/state/resource";
import { can } from "../permissions";
import { ownerOf, pathAtom, permissionsAtom, zenithAtom } from "../state";

export type FieldKind =
  | "String" | "Text" | "RichText" | "Number" | "Boolean" | "Date" | "DateTime" | "Email" | "URL"
  | "Select" | "MultiSelect" | "Array" | "Pointer" | "Relation" | "File" | "JSON";

export interface Field {
  name: string;
  type: FieldKind;
  label?: string;
  description?: string;
  required?: boolean;
  /** One value per language. */
  localized?: boolean;
  /** Only for editors: it never reaches the readers. */
  private?: boolean;
  maxLength?: number;
  /** The type of what it points to. */
  targetClass?: string;
  options?: { value: string; label: string }[];
}
export interface ContentType {
  name: string;
  label?: string;
  description?: string;
  fields: Field[];
  locales: string[];
  defaultLocale: string;
  public: boolean;
  singleton: boolean;
  slug: boolean;
  slugFrom?: string;
  rev: number;
}
export type Values = Record<string, unknown>;
export interface Entry {
  objectId: string;
  type: string;
  rev: number;
  status: "draft" | "published" | "modified";
  fields: Values;
  slug: Record<string, string>;
  publishedAt: string | null;
  publishedVersion: number | null;
  publishAt: string | null;
  unpublishAt: string | null;
  scheduleError: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  updatedAt: string;
  names?: Record<string, string>;
}
export interface MediaFile {
  name: string;
  title: string;
  contentType: string | null;
  size: number | null;
  public: boolean;
  url?: string;
  createdAt: string;
}
export interface FileValue {
  __type: "File";
  name: string;
}

export const ENTRIES = "/zen/cms/entries";
export const TYPES = "/zen/cms/types";
export const MEDIA = "/zen/cms/media";
export const entryPath = (id: string, step = ""): string => `${ENTRIES}/${encodeURIComponent(id)}${step}`;

export const allowsAtom = atom((get) => {
  const has = get(permissionsAtom);
  return { edit: can(has, "cms:edit"), publish: can(has, "cms:publish"), types: can(has, "cms:types") };
});

export const typesAtom = resourceAtom<ContentType[]>((get, signal) =>
  get(zenithAtom)?.call<{ results: ContentType[] }>(TYPES, { signal }).then((r) => r.results), ownerOf);

export const nameOfType = (type: ContentType | undefined, name = ""): string => type?.label ?? type?.name ?? name;
export const nameOfField = (field: Field): string => field.label ?? field.name;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** What an entry is called: its first text, in the language readers get by default. */
export function titleOf(type: ContentType | undefined, fields: Values): string {
  const texts = type?.fields.filter((f) => f.type === "String" || f.type === "Text") ?? [];
  const first = texts.find((f) => f.name === type?.slugFrom);
  for (const f of first ? [first, ...texts] : texts) {
    const value = fields[f.name];
    const v = f.localized ? (isObject(value) ? value[type!.defaultLocale] ?? Object.values(value)[0] : undefined) : value;
    if (typeof v === "string" && v.trim()) return v.length > 120 ? `${v.slice(0, 120)}…` : v;
  }
  return "";
}

// ── The list ──
export const PAGE = 25;
export interface EntriesView {
  q: string;
  type: string;
  status: string;
  page: number;
}
const START: EntriesView = { q: "", type: "", status: "", page: 1 };
const entriesView = atom(START);
export const entriesViewAtom = atom((get) => get(entriesView), (get, set, change: Partial<EntriesView>) =>
  // Another question starts from its first page.
  set(entriesView, { ...get(entriesView), page: 1, ...change }));
export interface EntriesPage {
  results: Entry[];
  count: number;
  names?: Record<string, string>;
}
export const entriesAtom = resourceAtom<EntriesPage>((get, signal) => {
  const { q, type, status, page } = get(entriesView);
  return get(zenithAtom)?.call<EntriesPage>(ENTRIES, {
    query: {
      q: q.trim() || undefined,
      type: type || undefined,
      status: status || undefined,
      limit: PAGE,
      skip: (page - 1) * PAGE,
      count: 1,
    },
    signal,
  });
}, ownerOf);

// ── One entry ──
/** `/content/:id` or `/content/new/:type`. */
export const placeAtom = atom((get): { id: string } | { newOf: string } | null => {
  const [, , , area, id, type] = get(pathAtom)?.split("/") ?? [];
  if (area !== "content" || !id) return null;
  return id === "new" ? { newOf: decodeURIComponent(type ?? "") } : { id: decodeURIComponent(id) };
});
const entryKeyAtom = atom((get) => {
  const place = get(placeAtom);
  return `${ownerOf(get)}\0${place ? ("id" in place ? place.id : `new ${place.newOf}`) : ""}`;
});
export const loadedEntryAtom = resourceAtom<Entry>((get, signal) => {
  const place = get(placeAtom);
  return place && "id" in place ? get(zenithAtom)?.call<Entry>(entryPath(place.id), { signal }) : undefined;
}, (get) => get(entryKeyAtom));

/** What Zenith answered to the last change, newer than what was loaded. */
const answers = atom<Record<string, Entry>>({});
export const entryAtom = atom(
  (get): Entry | null => {
    const loaded = get(loadedEntryAtom).data;
    const answer = get(answers)[get(entryKeyAtom)];
    if (!loaded) return null;
    return answer && answer.rev >= loaded.rev ? { ...answer, names: loaded.names } : loaded;
  },
  (get, set, entry: Entry) => set(answers, { ...get(answers), [get(entryKeyAtom)]: entry }),
);

/**
 * What was written and not saved. It stays while the dashboard is open, so looking at another page loses nothing. A
 * localized field holds only the languages that were touched; `null` empties one.
 */
export interface Edit {
  fields: Values;
  slug: Record<string, string | null>;
}
const edits = atom<Record<string, Edit>>({});
export const anyEditAtom = atom((get) => Object.keys(get(edits)).length > 0);
export const editAtom = atom(
  (get): Edit | null => get(edits)[get(entryKeyAtom)] ?? null,
  (get, set, edit: Edit | null) => {
    const { [get(entryKeyAtom)]: _gone, ...rest } = get(edits);
    set(edits, edit ? { ...rest, [get(entryKeyAtom)]: edit } : rest);
  },
);
export const writeAtom = atom(null, (get, set, field: Field, locale: string, value: unknown) => {
  const now = get(editAtom) ?? { fields: {}, slug: {} };
  const was = now.fields[field.name];
  const next = field.localized ? { ...(isObject(was) ? was : {}), [locale]: value } : value;
  set(editAtom, { ...now, fields: { ...now.fields, [field.name]: next } });
});
export const writeSlugAtom = atom(null, (get, set, locale: string, value: string) => {
  const now = get(editAtom) ?? { fields: {}, slug: {} };
  set(editAtom, { ...now, slug: { ...now.slug, [locale]: value || null } });
});

/** What went out is saved. What was typed meanwhile is not. */
export const settleAtom = atom(null, (get, set, sent: Edit) => {
  const now = get(editAtom);
  if (!now) return;
  const left = <T>(a: Record<string, T>, b: Record<string, T>) => Object.fromEntries(Object.entries(a).filter(([k, v]) => b[k] !== v));
  const rest = { fields: left(now.fields, sent.fields), slug: left(now.slug, sent.slug) };
  set(editAtom, Object.keys(rest.fields).length || Object.keys(rest.slug).length ? rest : null);
});

/** What was typed in a new entry while it was being created goes on in the entry it has become. */
export const carryAtom = atom(null, (get, set, id: string) => {
  const { [get(entryKeyAtom)]: left, ...rest } = get(edits);
  set(edits, left ? { ...rest, [`${ownerOf(get)}\0${id}`]: left } : rest);
});

/** The entry with what has been written over it. */
export function withEdit(type: ContentType, entry: Pick<Entry, "fields" | "slug"> | null, edit: Edit | null) {
  const fields: Values = { ...entry?.fields };
  for (const [name, value] of Object.entries(edit?.fields ?? {})) {
    const f = type.fields.find((x) => x.name === name);
    fields[name] = f?.localized ? { ...(isObject(fields[name]) ? fields[name] : {}), ...(value as Values) } : value;
  }
  return { fields, slug: { ...entry?.slug, ...edit?.slug } as Record<string, string | null> };
}
export const valueIn = (field: Field, fields: Values, locale: string): unknown => {
  const v = fields[field.name];
  return (field.localized ? (isObject(v) ? v[locale] : undefined) : v) ?? undefined;
};
const isEmpty = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);

export type Problem = "required" | "badEmail" | "badUrl" | "badSlug";
/** What is wrong, by field and language. Only publishing asks for what is required. */
export function problemsOf(
  type: ContentType,
  now: ReturnType<typeof withEdit>,
  toPublish: boolean,
): { field: string; locale: string; problem: Problem }[] {
  const out: { field: string; locale: string; problem: Problem }[] = [];
  for (const f of type.fields) {
    for (const locale of f.localized ? type.locales : [type.defaultLocale]) {
      const v = valueIn(f, now.fields, locale);
      if (isEmpty(v)) {
        if (toPublish && f.required && locale === type.defaultLocale) out.push({ field: f.name, locale, problem: "required" });
      } else if (f.type === "Email" && !/^[^\s@<>"]{1,64}@[^\s@<>"]{1,253}$/.test(String(v))) {
        out.push({ field: f.name, locale, problem: "badEmail" });
      } else if (f.type === "URL" && !(/^https?:\/\/[^/\s\\]/i.test(String(v)) && !/\s/.test(String(v)) && URL.canParse(String(v)))) {
        out.push({ field: f.name, locale, problem: "badUrl" });
      }
    }
  }
  for (const [locale, s] of Object.entries(now.slug)) {
    if (s && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s)) out.push({ field: SLUG, locale, problem: "badSlug" });
  }
  if (toPublish && type.slug && !now.slug[type.defaultLocale] && !slugSource(type, now.fields)) {
    out.push({ field: SLUG, locale: type.defaultLocale, problem: "required" });
  }
  return out;
}
export const SLUG = " slug";
/** Zenith makes the address that is missing from this text. */
const slugSource = (type: ContentType, fields: Values): string => {
  const f = type.fields.find((x) => x.name === type.slugFrom);
  return f ? slugify(String(valueIn(f, fields, type.defaultLocale) ?? "")) : "";
};
export const slugify = (s: string): string =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 128).replace(/^-+|-+$/g, "");

/** Somebody saved the entry while it was being written here. */
export const isConflict = (e: unknown): boolean => e instanceof ApiError && e.status === 409 && e.code !== 137;
export const isTaken = (e: unknown): boolean => e instanceof ApiError && e.code === 137;

// ── The library ──
export const FILES = 24;
export interface MediaView {
  q: string;
  kind: string;
  page: number;
}
/** The library page and the picker each look at it in their own way. */
export function mediaAtoms() {
  const view = atom<MediaView>({ q: "", kind: "", page: 1 });
  return {
    view: atom((get) => get(view), (get, set, change: Partial<MediaView>) => set(view, { ...get(view), page: 1, ...change })),
    list: resourceAtom<{ results: MediaFile[]; count: number }>((get, signal) => {
      const { q, kind, page } = get(view);
      return get(zenithAtom)?.call(MEDIA, {
        query: { q: q.trim() || undefined, kind: kind || undefined, limit: FILES, skip: (page - 1) * FILES, count: 1 },
        signal,
      });
    }, ownerOf),
  };
}
export type MediaAtoms = ReturnType<typeof mediaAtoms>;
export const libraryAtoms = mediaAtoms();

/** What is known of the files and entries that others point to; `null` for one that is gone. */
export const knownFilesAtom = atom<Record<string, MediaFile | null>>({});
export const knownTitlesAtom = atom<Record<string, string | null>>({});
