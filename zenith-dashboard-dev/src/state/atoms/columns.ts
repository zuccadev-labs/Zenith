import { atom } from "jotai";
import type { ColumnPreference } from "@core/api/client";
import type { Schema } from "@core/parse/types";
import { readPreference, writePreference } from "@core/state/storage";
import { appAtom, slugAtom } from "./location";
import { schemaAtom } from "./schemas";

export interface Column {
  name: string;
  visible: boolean;
  width?: number;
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
    })),
    ...natural.filter((n) => !named.has(n)).map((name) => ({ name, visible: true })),
  ];
}

const changes = atom<Readonly<Record<string, Column[] | null>>>({});
const keyAtom = atom((get) => `columns:${get(slugAtom)}:${get(schemaAtom)?.className}`);

/** Columns of the open class. Writing null goes back to the operator's. */
export const columnsAtom = atom(
  (get): Column[] => {
    const schema = get(schemaAtom);
    if (!schema) return [];
    const key = get(keyAtom);
    const saved = key in get(changes) ? get(changes)[key] : readPreference(key, isColumns);
    return arrange(schema, saved ?? get(appAtom)?.columnPreference[schema.className]);
  },
  (get, set, columns: Column[] | null) => {
    const key = get(keyAtom);
    set(changes, { ...get(changes), [key]: columns });
    writePreference(key, columns ?? undefined);
  },
);
