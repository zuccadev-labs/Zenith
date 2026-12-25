/** From what a person calls a type and its fields to what Zenith keeps. The names of the code are never shown. */
import { type ContentType, type Field, type FieldKind, nameOfField, slugify } from "./model";

export const KINDS: readonly FieldKind[] = [
  "String", "Text", "RichText", "Number", "Boolean", "Date", "DateTime", "File", "Select", "MultiSelect", "Array", "Pointer", "Relation",
  "Email", "URL",
];
const RESERVED = ["objectId", "createdAt", "updatedAt", "publishedAt", "slug", "ACL"];

/** A field being written: `key` tells it apart while it has no name in Zenith. */
export interface DraftField {
  key: number;
  label: string;
  type: FieldKind;
  help: string;
  required: boolean;
  localized: boolean;
  private: boolean;
  targetClass: string;
  /** The options, as they read. */
  options: string[];
  /** What Zenith already has. */
  was?: Field;
}
export const draftOf = (key: number, was?: Field): DraftField => ({
  key,
  label: was ? nameOfField(was) : "",
  type: was?.type ?? "String",
  help: was?.description ?? "",
  required: !!was?.required,
  localized: !!was?.localized,
  private: !!was?.private,
  targetClass: was?.targetClass ?? "",
  options: was?.options?.map((o) => o.label ?? o.value) ?? [],
  was,
});

/** `base`, or `base-2`, `base2`… if it is taken. */
const free = (base: string, taken: Set<string>, join: string): string => {
  let name = base;
  for (let i = 2; taken.has(name); i++) name = `${base}${join}${i}`;
  taken.add(name);
  return name;
};
export const typeName = (label: string, taken: Iterable<string>): string => {
  const base = slugify(label).slice(0, 58).replace(/-+$/, "");
  return free(/^[a-z]/.test(base) ? base : `type${base ? `-${base}` : ""}`, new Set(taken), "-");
};
const fieldName = (label: string, taken: Set<string>): string => {
  const base = slugify(label).slice(0, 58).replace(/-+(.?)/g, (_m, c: string) => c.toUpperCase());
  return free(/^[a-z]/.test(base) ? base : `field${base}`, taken, "");
};

export const isChoice = (k: FieldKind): boolean => k === "Select" || k === "MultiSelect";
export const isLink = (k: FieldKind): boolean => k === "Pointer" || k === "Relation";

export type FieldProblem = "nameNeeded" | "sameName" | "optionNeeded" | "targetNeeded";
export function problemOf(f: DraftField, all: DraftField[]): FieldProblem | null {
  const label = f.label.trim().toLowerCase();
  if (!label) return "nameNeeded";
  if (all.some((x) => x !== f && x.label.trim().toLowerCase() === label)) return "sameName";
  if (isChoice(f.type) && !f.options.length) return "optionNeeded";
  if (isLink(f.type) && !f.targetClass) return "targetNeeded";
  return null;
}

/** The fields for Zenith, in order, and the name of the one the web address is made from. */
export function fieldsOf(drafts: DraftField[], languages: number, slugKey: number | null): { fields: Field[]; slugFrom?: string } {
  const taken = new Set([...RESERVED, ...drafts.flatMap((d) => (d.was ? [d.was.name] : []))]);
  let slugFrom: string | undefined;
  const fields = drafts.map((d): Field => {
    const same = d.was?.type === d.type ? d.was : undefined;
    const name = d.was?.name ?? fieldName(d.label, taken);
    if (d.key === slugKey) slugFrom = name;
    const values = new Set<string>();
    return {
      name,
      type: d.type,
      label: d.label.trim(),
      ...(d.help.trim() ? { description: d.help.trim() } : {}),
      ...(d.required ? { required: true } : {}),
      ...(d.localized && (languages > 1 || same?.localized) ? { localized: true } : {}),
      ...(d.private ? { private: true } : {}),
      ...(same?.maxLength ? { maxLength: same.maxLength } : {}),
      ...(isLink(d.type) ? { targetClass: d.targetClass } : {}),
      ...(isChoice(d.type)
        ? {
          options: d.options.map((label) => {
            const old = same?.options?.find((o) => (o.label ?? o.value) === label && !values.has(o.value));
            if (old) {
              values.add(old.value);
              return old;
            }
            // Never the value of another option, even one that is going: entries may still hold it.
            for (const o of same?.options ?? []) values.add(o.value);
            return { value: free(slugify(label) || "option", values, "-"), label };
          }),
        }
        : {}),
    };
  });
  return { fields, slugFrom };
}

export type TypeBody = Omit<ContentType, "rev" | "name"> & { name?: string; rev?: number };
