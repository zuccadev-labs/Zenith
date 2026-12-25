import { atom } from "jotai";
import type { ColumnPreference } from "@core/api/client";
import type { Schema } from "@core/parse/types";
import { appAtom, slugAtom } from "./location";
import { schemaAtom } from "./schemas";
import { ownPreference } from "./settings";

export interface Column {
  name: string;
  visible: boolean;
  width?: number;
  /** The last of the columns that stay in place when the table scrolls sideways. */
  last?: true;
}

const isColumns = (v: unknown): v is Column[] =>
  Array.isArray(v) && v.every((c) => c && typeof c === "object" && typeof (c as Column).name === "string");

/**
 * Columns in order: the ones chosen here or by the operator first, then the fields they did not know about. A field
 * that no longer exists drops out.
 */
export function arrange(schema: Schema, chosen: readonly (Column | ColumnPreference)[] = []): Column[] {
  const { objectId: _id, createdAt: _created, updatedAt: _updated, ACL: _acl, ...own } = schema.fields;
  const natural = ["objectId", ...Object.keys(own), "createdAt", "updatedAt", "ACL"].filter((n) => schema.fields[n]);
  const known = chosen.filter((c) => schema.fields[c.name]);
  const named = new Set(known.map((c) => c.name));
  return [
    ...known.map((c) => ({
      name: c.name,
      visible: c.visible !== false,
      ...("width" in c && typeof c.width === "number" ? { width: c.width } : {}),
      ...("last" in c && c.last === true ? { last: true as const } : {}),
    })),
    ...natural.filter((n) => !named.has(n)).map((name) => ({ name, visible: true })),
  ];
}

/** The columns chosen here, without the ones the operator's configuration gives. */
export const ownColumnsAtom = ownPreference(
  (get) => `columns:${get(slugAtom)}:${get(schemaAtom)?.className}`,
  (get) => `browser.columns.class.${get(schemaAtom)?.className}`,
  isColumns,
);
/** Columns of the open class. Writing null goes back to the operator's. */
export const columnsAtom = atom(
  (get): Column[] => {
    const schema = get(schemaAtom);
    return schema ? arrange(schema, get(ownColumnsAtom) ?? get(appAtom)?.columnPreference[schema.className]) : [];
  },
  (_get, set, columns: Column[] | null) => set(ownColumnsAtom, columns),
);

/** The columns that stay: up to the one chosen, or the id alone. */
export function fixedColumns(columns: readonly Column[]): Set<string> {
  const shown = columns.filter((c) => c.visible).map((c) => c.name);
  const last = columns.find((c) => c.last && c.visible)?.name;
  return new Set(last ? shown.slice(0, shown.indexOf(last) + 1) : shown.includes("objectId") ? ["objectId"] : []);
}

const isNames = (v: unknown): v is Record<string, string> =>
  !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "string");
/** The field that stands for the objects of each class where something points to them, instead of the id. */
export const pointerKeysAtom = ownPreference((get) => `pointer-keys:${get(slugAtom)}`, () => "browser.columns.pointer.keys", isNames);
