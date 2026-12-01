/**
 * Registro de clases de `Zen.Cloud.defineSchema()`.
 *
 * `Zen.DB.insert()` applies the defaults and requires the required fields; `Zen.DB.update()` refuses to clear a
 * required field. The schema trait (traits/schema/schema.trait.ts) reads this registry too: the classes appear in
 * `/schemas` and the CRUD and LiveQuery know them, closed to everyone but the master key unless `options.clp` opens
 * them.
 */
import { ZenithErrors } from "./errors.ts";

/** Definición de un campo de una clase registrada. */
export interface CloudSchemaField {
  type: string;
  required?: boolean;
  defaultValue?: unknown;
  targetClass?: string;
}

/** Options of a class: its CLP (Parse shape), indexes, and hints such as `x-database`. */
export interface CloudSchemaOptions {
  clp?: Record<string, unknown>;
  indexes?: Record<string, unknown>;
  [hint: string]: unknown;
}

const schemas = new Map<
  string,
  { fields: Record<string, CloudSchemaField>; options: CloudSchemaOptions }
>();

/** Registers (or replaces) the fields of a class. Redefining it with other fields warns: the last one wins. */
export function defineSchema(
  className: string,
  fields: Record<string, CloudSchemaField>,
  options: CloudSchemaOptions = {},
): void {
  const previous = schemas.get(className);
  if (previous && JSON.stringify(previous.fields) !== JSON.stringify(fields)) {
    console.warn(
      `[Zen.Cloud] defineSchema("${className}"): defined again with other fields; the last definition wins.`,
    );
  }
  schemas.set(className, { fields, options: options ?? {} });
}

export function getSchema(className: string): Record<string, CloudSchemaField> | undefined {
  return schemas.get(className)?.fields;
}

/** The options a class was defined with, if it was. */
export function getSchemaOptions(className: string): CloudSchemaOptions | undefined {
  return schemas.get(className)?.options;
}

/** Every class defined so far, by name. */
export function definedSchemaNames(): string[] {
  return [...schemas.keys()];
}

/** Applies `fields` to a new document: their defaults, then the required ones. Pure: the registry is not read. */
export function applyFields(
  className: string,
  fields: Record<string, CloudSchemaField>,
  document: Record<string, any>,
): Record<string, any> {
  const result = { ...document };
  for (const [name, field] of Object.entries(fields)) {
    if (result[name] === undefined && field.defaultValue !== undefined) {
      result[name] = structuredClone(field.defaultValue);
    }
    if (field.required && (result[name] === undefined || result[name] === null)) {
      throw ZenithErrors.validationFailed(`${className}.${name} is required.`);
    }
  }
  return result;
}

/** Aplica los valores por defecto y exige los campos requeridos de una clase registrada. */
export function applySchema(className: string, document: Record<string, any>): Record<string, any> {
  const fields = schemas.get(className)?.fields;
  return fields ? applyFields(className, fields, document) : document;
}

/**
 * Checks an update of a registered class: it may not clear a required field (set it to `null` or `undefined`, or
 * delete it with `{__op: "Delete"}`). The fields it does not touch are not checked.
 */
export function checkSchemaUpdate(className: string, update: Record<string, any>): void {
  const fields = schemas.get(className)?.fields;
  if (!fields) return;
  for (const [name, field] of Object.entries(fields)) {
    if (!field.required || !(name in update)) continue;
    const v = update[name];
    if (v === undefined || v === null || (typeof v === "object" && v.__op === "Delete")) {
      throw ZenithErrors.validationFailed(`${className}.${name} is required.`);
    }
  }
}
