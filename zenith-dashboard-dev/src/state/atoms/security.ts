import { atom } from "jotai";
import type { ClassLevelPermissions, Schema } from "@core/parse/types";
import { serverInfoAtom, schemasAtom } from "./schemas";

export type FindingId =
  | "openWrite"
  | "openRead"
  | "openFields"
  | "classCreation"
  | "masterOverHttp"
  | "notProduction";

export interface Finding {
  id: FindingId;
  level: "high" | "medium" | "low";
  /** The class it is about, when it is about one. */
  className?: string;
  operations?: string[];
}

const RANK = { high: 0, medium: 1, low: 2 };

/** Operations of a class anyone can do, signed in or not. Without permissions Zenith and Parse leave them all open. */
export function publicOperations(clp: ClassLevelPermissions | undefined): string[] {
  const operations = ["get", "find", "count", "create", "update", "delete", "addField"] as const;
  return operations.filter((o) => {
    const rule = (clp as Record<string, Record<string, unknown> | undefined> | undefined)?.[o];
    return rule === undefined ? clp === undefined || Object.keys(clp).length === 0 : rule["*"] === true;
  });
}

/** What the permissions and settings leave open. It reads what Zenith says and tries nothing. */
export function review(
  schemas: readonly Schema[],
  settings: { production?: boolean; allowClientClassCreation?: boolean; masterKeyOverHttp?: boolean } = {},
): Finding[] {
  const found: Finding[] = [];
  if (settings.masterKeyOverHttp) found.push({ id: "masterOverHttp", level: "high" });
  if (settings.allowClientClassCreation) found.push({ id: "classCreation", level: "medium" });
  if (settings.production === false) found.push({ id: "notProduction", level: "low" });
  for (const s of schemas) {
    // Zenith guards its own classes itself.
    if (s.className.startsWith("_") || s.definedBy) continue;
    const open = publicOperations(s.classLevelPermissions);
    const write = open.filter((o) => o === "create" || o === "update" || o === "delete");
    if (write.length) found.push({ id: "openWrite", level: "high", className: s.className, operations: write });
    if (open.includes("addField")) found.push({ id: "openFields", level: "medium", className: s.className });
    if (open.includes("find")) found.push({ id: "openRead", level: "low", className: s.className, operations: ["find"] });
  }
  return found.sort((a, b) => RANK[a.level] - RANK[b.level] || (a.className ?? "").localeCompare(b.className ?? ""));
}

export const findingsAtom = atom((get) => {
  const schemas = get(schemasAtom).data?.schemas;
  return schemas ? review(schemas, get(serverInfoAtom).data?.zenith) : undefined;
});
