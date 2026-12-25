/** Parse's wire format, as Zenith speaks it. */

export const FIELD_TYPES = [
  "String",
  "Number",
  "Boolean",
  "Date",
  "Object",
  "Array",
  "Pointer",
  "Relation",
  "File",
  "GeoPoint",
  "Polygon",
  "Bytes",
] as const;

/** A field type a person can choose, plus `ACL`, which every class has. */
export type FieldType = (typeof FIELD_TYPES)[number] | "ACL";

export interface Field {
  type: FieldType;
  targetClass?: string;
  required?: boolean;
  defaultValue?: unknown;
}

export interface Pointer {
  __type: "Pointer";
  className: string;
  objectId: string;
}
export interface ParseDate {
  __type: "Date";
  iso: string;
}
export interface ParseFile {
  __type: "File";
  name: string;
  url?: string;
}
export interface GeoPoint {
  __type: "GeoPoint";
  latitude: number;
  longitude: number;
}
export interface Polygon {
  __type: "Polygon";
  coordinates: [number, number][];
}
export interface Bytes {
  __type: "Bytes";
  base64: string;
}
export interface Relation {
  __type: "Relation";
  className: string;
}

export type AclRule = { read?: boolean; write?: boolean; r?: boolean; w?: boolean };
export type Acl = Record<string, AclRule>;

export interface ParseObject {
  objectId: string;
  createdAt?: string;
  updatedAt?: string;
  ACL?: Acl;
  [field: string]: unknown;
}

export type ClpRule = Record<string, boolean | string[]>;
export interface ClassLevelPermissions {
  protectedFields?: Record<string, string[]>;
  [operation: string]: ClpRule | Record<string, string[]> | string[] | undefined;
}

export interface Schema {
  className: string;
  fields: Record<string, Field>;
  classLevelPermissions?: ClassLevelPermissions;
  indexes?: Record<string, Record<string, unknown>>;
  /** Set when a Zenith piece or Cloud Code defines the class: `trait:ZenithCRM`. */
  definedBy?: string;
}

/** Fields the server writes. */
export const SERVER_FIELDS: ReadonlySet<string> = new Set(["objectId", "createdAt", "updatedAt"]);
/** Fields every class has: they cannot be deleted. */
export const BASE_FIELDS: ReadonlySet<string> = new Set(["objectId", "createdAt", "updatedAt", "ACL"]);

export const pointer = (className: string, objectId: string): Pointer => ({ __type: "Pointer", className, objectId });
export const relation = (className: string): Relation => ({ __type: "Relation", className });

export const CLASS_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;
