import { atom } from "jotai";
import { isMissing } from "@core/api/zenith";
import type { Schema } from "@core/parse/types";
import { resourceAtom } from "@core/state/resource";
import { appAtom, placeNameAtom, sectionAtom, slugAtom, zenithAtom } from "./location";

const key = (get: <V>(a: import("jotai").Atom<V>) => V) => get(slugAtom) ?? "";

export const schemasAtom = resourceAtom((get, signal) => get(zenithAtom)?.schemas(signal), key);

export interface ClassGroups {
  own: string[];
  system: string[];
  /** Defined by a Zenith piece or by Cloud Code. */
  pieces: string[];
}

export function groupClasses(schemas: readonly Schema[]): ClassGroups {
  const groups: ClassGroups = { own: [], system: [], pieces: [] };
  for (const s of schemas) {
    if (s.className.startsWith("_")) groups.system.push(s.className);
    else if (s.definedBy?.startsWith("trait:")) groups.pieces.push(s.className);
    else groups.own.push(s.className);
  }
  for (const list of Object.values(groups) as string[][]) list.sort((a, b) => a.localeCompare(b));
  return groups;
}

export const classGroupsAtom = atom((get) => groupClasses(get(schemasAtom).data?.schemas ?? []));
export const classNamesAtom = atom((get) => (get(schemasAtom).data?.schemas ?? []).map((s) => s.className).sort());

/** The class open in the browser. */
export const classNameAtom = atom((get) => get(sectionAtom) === "browser" ? get(placeNameAtom) : undefined);
export const schemaAtom = atom((get): Schema | null => {
  const name = get(classNameAtom);
  return get(schemasAtom).data?.schemas.find((s) => s.className === name) ?? null;
});
export const fieldsOfAtom = atom((get) => {
  const byName = new Map((get(schemasAtom).data?.schemas ?? []).map((s) => [s.className, s.fields]));
  return (className: string): Schema["fields"] | undefined => byName.get(className);
});
/** Whether Zenith does not describe this class, so its fields are the ones Parse documents and its schema is not edited. */
export const assumedSchemaAtom = atom((get) => get(schemasAtom).data?.assumed.has(get(classNameAtom) ?? "") ?? false);

/** Objects per class for the list, four requests at a time. The classes of the pieces are only counted when opened. */
export const countsAtom = resourceAtom((get, signal) => {
  const zenith = get(zenithAtom);
  const schemas = get(schemasAtom);
  if (!zenith || schemas.status !== "ready" || !get(appAtom)) return undefined;
  const { own, system } = get(classGroupsAtom);
  return countAll(zenith, [...own, ...system], signal);
}, key);

export async function countAll(
  zenith: { count(name: string, signal?: AbortSignal): Promise<number> },
  names: readonly string[],
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, number>> {
  const counts = new Map<string, number>();
  const queue = [...names];
  const worker = async () => {
    for (let name = queue.shift(); name !== undefined && !signal?.aborted; name = queue.shift()) {
      try {
        counts.set(name, await zenith.count(name, signal));
      } catch {
        // A class this session may not count has no number next to it.
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return counts;
}

export interface ServerInfo {
  parseServerVersion?: string;
  features?: Record<string, Record<string, unknown> | undefined>;
  zenith?: { production?: boolean; allowClientClassCreation?: boolean; masterKeyOverHttp?: boolean };
}

/** What this Zenith says it can do: a control for something it lacks is not shown. */
export const serverInfoAtom = resourceAtom(
  (get, signal) => get(zenithAtom)?.call<ServerInfo>("/serverInfo", { signal }),
  key,
);
export const serverFeaturesAtom = atom((get) => get(serverInfoAtom).data?.features ?? {});

export interface StoredIndex {
  name: string;
  fields: Record<string, unknown>;
  unique?: boolean;
  expireAfterSeconds?: number;
  /** In the schema. The rest are the engine's or were made by hand. */
  declared: boolean;
  /** In the schema and not in the database. */
  missing?: boolean;
}
/** The indexes of the open class: the real ones, or those of its schema when Zenith cannot list them. */
export const indexesAtom = resourceAtom(async (get, signal): Promise<StoredIndex[]> => {
  const schema = get(schemaAtom);
  const zenith = get(zenithAtom);
  if (!schema || !zenith) return [];
  const inSchema = Object.entries(schema.indexes ?? {}).map(([name, fields]): StoredIndex => ({ name, fields, declared: true }));
  const real = await zenith.indexes(schema.className, signal).catch((e) => {
    if (isMissing(e) || (e as { status?: number }).status === 501) return null;
    throw e;
  });
  if (!real) return inSchema;
  const missing = new Set(real.missing);
  return [...real.results, ...inSchema.filter((i) => missing.has(i.name)).map((i) => ({ ...i, missing: true }))];
}, (get) => `${key(get)}|${get(classNameAtom)}`);
