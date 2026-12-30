/**
 * Registro de clases de `Zen.Cloud.defineSchema()`, and the owners of the classes engine traits define.
 *
 * `Zen.DB.insert()` applies the defaults and requires the required fields; `Zen.DB.update()` refuses to clear a
 * required field. The schema trait (traits/schema/schema.trait.ts) reads this registry too: the classes appear in
 * `/schemas` and the CRUD and LiveQuery know them, closed to everyone but the master key unless `options.clp` opens
 * them.
 */
import { AppMap, currentApp, registeringApp } from "./app-scope.ts";
import { zenithContext } from "./context.ts";
import { ZenithErrors } from "./errors.ts";

/** Definición de un campo de una clase registrada. */
export interface CloudSchemaField {
  type: string;
  required?: boolean;
  defaultValue?: unknown;
  targetClass?: string;
  /** Stored encrypted (fieldEncryption piece); reads answer the plain value. */
  sensitive?: boolean;
  /** With `sensitive`: also a blind index, so equality queries (`$eq`, `$in`, `$ne`, `$nin`) work. */
  searchable?: boolean;
}

/** Options of a class: its CLP (Parse shape), indexes, and hints such as `x-database`. */
export interface CloudSchemaOptions {
  clp?: Record<string, unknown>;
  indexes?: Record<string, unknown>;
  /**
   * Each object belongs to one customer (multiTenant), in its `tenantId` field: writes from a customer's request get
   * that customer's id and cannot name another (119), and LiveQuery sends an object only to its customer's
   * connections. Off by default: other classes keep their ACL as the only filter.
   */
  tenantScoped?: boolean;
  [hint: string]: unknown;
}

interface DefinedClass {
  fields: Record<string, CloudSchemaField>;
  options: CloudSchemaOptions;
}
const schemas = new AppMap<string, DefinedClass>();

/** A class as the running code's app has it. When the app is not known, any app's: its limits still apply. */
const definedClass = (className: string): DefinedClass | undefined =>
  schemas.get(className) ?? (currentApp() ? undefined : schemas.anyone(className));

/**
 * Classes an engine trait owns (className → trait name), claimed with {@link claimTraitClass} when the schema
 * capability registers them (`defineTraitSchema`, traits/schema/schema.trait.ts). Each app has its own, since each has
 * its own pieces: in one app a class cannot be defined both by a trait and by Cloud Code or a plugin, whichever comes
 * first, and a class defined for every app cannot be a trait's in any.
 */
const traitClasses = new AppMap<string, string>();

/** Two owners for one class: a boot error, never a silent "last one wins". */
export class SchemaConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SchemaConflictError";
  }
}

/**
 * Records that `trait` owns `className`. The same trait may claim it again (one composition per app); another
 * trait, or a class already defined with `Zen.Cloud.defineSchema()`, throws {@link SchemaConflictError}.
 */
export function claimTraitClass(trait: string, className: string): void {
  const owner = traitClasses.get(className);
  if (owner && owner !== trait) {
    throw new SchemaConflictError(
      `Class "${className}" is defined by two traits, "${owner}" and "${trait}": each class has one owner. ` +
        `Turn off the feature of one of them.`,
    );
  }
  if (schemas.has(className)) {
    throw new SchemaConflictError(
      `Class "${className}" is defined with Zen.Cloud.defineSchema() (Cloud Code or a plugin) and by the trait ` +
        `"${trait}", which keeps its own data there. Rename the Cloud Code class, or turn off the feature that ` +
        `composes "${trait}".`,
    );
  }
  traitClasses.set(className, trait, zenithContext.getStore()?.appId);
}

/** The trait that owns `className`, if one does. */
export function traitClassOwner(className: string): string | undefined {
  return traitClasses.get(className) ??
    (currentApp() ? undefined : traitClasses.anyone(className));
}

/**
 * Registers (or replaces) the fields of a class. Redefining it with other fields warns: the last one wins. A class
 * that an engine trait owns cannot be defined here: it throws {@link SchemaConflictError}.
 */
export function defineSchema(
  className: string,
  fields: Record<string, CloudSchemaField>,
  options: CloudSchemaOptions = {},
): void {
  const owner = registeringApp() ? traitClasses.get(className) : traitClasses.anyone(className);
  if (owner) {
    throw new SchemaConflictError(
      `Zen.Cloud.defineSchema("${className}"): the class belongs to the trait "${owner}", which keeps its own ` +
        `data there. Rename the class, or turn off the feature that composes "${owner}".`,
    );
  }
  const previous = schemas.get(className);
  if (previous && JSON.stringify(previous.fields) !== JSON.stringify(fields)) {
    console.warn(
      `[Zen.Cloud] defineSchema("${className}"): defined again with other fields; the last definition wins.`,
    );
  }
  schemas.set(className, { fields, options: options ?? {} });
}

export function getSchema(className: string): Record<string, CloudSchemaField> | undefined {
  return definedClass(className)?.fields;
}

/** The options a class was defined with, if it was. */
export function getSchemaOptions(className: string): CloudSchemaOptions | undefined {
  return definedClass(className)?.options;
}

/** Whether `className` was declared tenant-scoped (`defineSchema(…, { tenantScoped: true })`). */
export function isTenantScoped(className: string): boolean {
  return definedClass(className)?.options?.tenantScoped === true;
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
  const fields = definedClass(className)?.fields;
  return fields ? applyFields(className, fields, document) : document;
}

/**
 * Checks an update of a registered class: it may not clear a required field (set it to `null` or `undefined`, or
 * delete it with `{__op: "Delete"}`). The fields it does not touch are not checked.
 */
export function checkSchemaUpdate(className: string, update: Record<string, any>): void {
  const fields = definedClass(className)?.fields;
  if (!fields) return;
  for (const [name, field] of Object.entries(fields)) {
    if (!field.required || !(name in update)) continue;
    const v = update[name];
    if (v === undefined || v === null || (typeof v === "object" && v.__op === "Delete")) {
      throw ZenithErrors.validationFailed(`${className}.${name} is required.`);
    }
  }
}
