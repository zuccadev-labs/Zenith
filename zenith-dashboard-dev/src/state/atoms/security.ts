import { atom } from "jotai";
import { resourceAtom } from "@core/state/resource";
import type { ClassLevelPermissions, Schema } from "@core/parse/types";
import { slugAtom } from "./location";
import { schemasAtom, serverFeaturesAtom, serverInfoAtom } from "./schemas";
import { operatorAtom } from "./tools";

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

export interface SecurityGroup {
  name: string;
  state: "success" | "fail";
  checks: { title: string; state: "success" | "fail"; warning?: string; solution?: string }[];
}
/** Zenith's own report, as Parse Server's. Empty when it is off, or this Zenith has none. */
export const securityReportAtom = resourceAtom(async (get, signal): Promise<SecurityGroup[]> => {
  const zenith = get(operatorAtom);
  if (!zenith || get(serverFeaturesAtom).settings?.securityCheck !== true) return [];
  return (await zenith.call<{ report: { groups: SecurityGroup[] } }>("/security", { signal })).report.groups;
}, (get) => get(slugAtom) ?? "");
