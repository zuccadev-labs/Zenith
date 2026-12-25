// @vitest-environment jsdom
import { createStore } from "jotai";
import { describe, expect, it } from "vitest";
import { type ContentType, editAtom, type Entry, problemsOf, settleAtom, titleOf, withEdit, writeAtom } from "../src/content/model";
import { canEdit, wordsOf } from "../src/content/RichText";
import { type DraftField, draftOf, fieldsOf, problemOf, typeName } from "../src/content/type-form";

const type: ContentType = {
  name: "article",
  fields: [
    { name: "title", type: "String", required: true, localized: true },
    { name: "mail", type: "Email" },
    { name: "site", type: "URL" },
  ],
  locales: ["en", "es"],
  defaultLocale: "en",
  public: true,
  singleton: false,
  slug: true,
  slugFrom: "title",
  rev: 1,
};
const entry = { fields: { title: { en: "One", es: "Uno" }, mail: "a@b.test" }, slug: { en: "one" } } as unknown as Entry;

describe("what was written over an entry", () => {
  it("changes only the languages that were touched", () => {
    const store = createStore();
    store.set(writeAtom, type.fields[0]!, "es", "Primero");
    store.set(writeAtom, type.fields[1]!, "en", null);
    const edit = store.get(editAtom)!;
    expect(edit.fields).toEqual({ title: { es: "Primero" }, mail: null });
    expect(withEdit(type, entry, edit).fields).toEqual({ title: { en: "One", es: "Primero" }, mail: null });
    expect(entry.fields.title).toEqual({ en: "One", es: "Uno" });
  });

  it("keeps what was typed while the rest was being saved", () => {
    const store = createStore();
    store.set(writeAtom, type.fields[1]!, "en", "x@y.test");
    const sent = store.get(editAtom)!;
    store.set(writeAtom, type.fields[2]!, "en", "https://a.test");
    store.set(settleAtom, sent);
    expect(store.get(editAtom)?.fields).toEqual({ site: "https://a.test" });
    store.set(settleAtom, store.get(editAtom)!);
    expect(store.get(editAtom)).toBeNull();
  });

  it("asks for what is required only to publish, and for what is wrong always", () => {
    const now = withEdit(type, null, { fields: { mail: "nobody", site: "www.a.test" }, slug: { en: "Not This" } });
    const wrong = [["mail", "badEmail"], ["site", "badUrl"], [" slug", "badSlug"]];
    expect(problemsOf(type, now, false).map((p) => [p.field, p.problem])).toEqual(wrong);
    expect(problemsOf(type, now, true).map((p) => [p.field, p.problem])).toEqual([["title", "required"], ...wrong]);
    expect(problemsOf(type, withEdit(type, entry, null), true)).toEqual([]);
  });

  it("is called by its title, in the main language or in the one there is", () => {
    expect(titleOf(type, entry.fields)).toBe("One");
    expect(titleOf(type, { title: { es: "Uno" } })).toBe("Uno");
    expect(titleOf(type, {})).toBe("");
  });
});

describe("text with formatting", () => {
  const doc = (...content: unknown[]) => ({ type: "doc", content });
  const p = (...content: unknown[]) => ({ type: "paragraph", content });
  it("is edited only if it would come back the same", () => {
    expect(canEdit(undefined)).toBe(true);
    expect(canEdit(doc(
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "a" }] },
      p({ type: "text", text: "b", marks: [{ type: "link", attrs: { href: "https://a.test" } }] }),
      { type: "orderedList", content: [{ type: "listItem", content: [p({ type: "text", text: "c" })] }] },
    ))).toBe(true);
    for (
      const other of [
        doc({ type: "callout" }),
        doc({ type: "heading", attrs: { level: 5 }, content: [{ type: "text", text: "a" }] }),
        doc({ type: "paragraph", attrs: { align: "center" }, content: [{ type: "text", text: "a" }] }),
        doc(p({ type: "text", text: "a", marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }] })),
        "<p>html</p>",
        { ops: [{ insert: "a" }] },
      ]
    ) expect([other, canEdit(other)]).toEqual([other, false]);
    expect(wordsOf({ ops: [{ insert: "Hello" }] })).toBe("Hello");
  });
});

describe("the names of a type", () => {
  const field = (label: string, more: Partial<DraftField> = {}): DraftField => ({ ...draftOf(1), label, ...more });
  it("come from what a person calls it", () => {
    expect(typeName("Artículo del blog", [])).toBe("articulo-del-blog");
    expect(typeName("Artículo", ["articulo"])).toBe("articulo-2");
    expect(typeName("2027", [])).toBe("type-2027");
    expect(typeName("新闻", [])).toBe("type");
  });

  it("of its fields are new, valid and not taken", () => {
    const was = { name: "slug2", type: "String", label: "Old" } as const;
    const { fields, slugFrom } = fieldsOf(
      [draftOf(0, was), field("Slug", { key: 7 }), field("Fecha de salida"), field("fecha: de salida"), field("1ª foto")],
      1,
      7,
    );
    expect(fields.map((f) => f.name)).toEqual(["slug2", "slug3", "fechaDeSalida", "fechaDeSalida2", "field1Foto"]);
    expect(slugFrom).toBe("slug3");
  });

  it("an option keeps its value while it stays, and never takes that of another", () => {
    const was = { name: "size", type: "Select", options: [{ value: "s", label: "Small" }, { value: "big", label: "Large" }] } as const;
    const draft = { ...draftOf(0, { ...was, options: [...was.options] }), options: ["Large", "Big"] };
    expect(fieldsOf([draft], 1, null).fields[0]!.options).toEqual([{ value: "big", label: "Large" }, { value: "big-2", label: "Big" }]);
  });

  it("two fields with one name, or an empty choice, do not go through", () => {
    const a = field("Size"), b = field("size "), c = field("Kind", { type: "Select" }), d = field("Writer", { type: "Pointer" });
    const all = [a, b, c, d, field(" ")];
    expect(all.map((f) => problemOf(f, all))).toEqual(["sameName", "sameName", "optionNeeded", "targetNeeded", "nameNeeded"]);
  });
});
