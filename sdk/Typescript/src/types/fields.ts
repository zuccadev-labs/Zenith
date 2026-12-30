/**
 * The values of an object's fields as the server sends them (Parse's format), and what ZenithObject and ZenithQuery do
 * with a class that says its fields (`ZenithObject<Fields>`, which `zen types` writes). Without them everything is `any`.
 */

/**
 * A Pointer to another object. Compatible with the Parse Server pointer protocol:
 * `{ __type: "Pointer", className, objectId }`.
 */
export interface ZenithPointer<C extends string = string> {
  __type: "Pointer";
  className: C;
  objectId: string;
}

/** What a Pointer becomes when the query asks for it with `include()`: the object, with the fields it has. */
export type ZenithIncluded<C extends string, F> = { __type: "Object"; className: C } & Partial<F>;

/** A date field. `createdAt` and `updatedAt` are a `Date`; the others come as they are stored. */
export interface ZenithDate {
  __type: "Date";
  iso: string;
}

export interface ZenithGeoPoint {
  __type: "GeoPoint";
  latitude: number;
  longitude: number;
}

export interface ZenithPolygon {
  __type: "Polygon";
  coordinates: [number, number][];
}

export interface ZenithBytes {
  __type: "Bytes";
  base64: string;
}

/** A file in a field: what `ZenithFile.toJSON()` gives. */
export interface ZenithFileValue {
  __type: "File";
  name: string;
  url?: string;
}

/** A Relation as it is read: only its class. Its members are asked for with a query. */
export interface ZenithRelation<C extends string = string> {
  __type: "Relation";
  className: C;
}

/** Adds members to a Relation, or removes them. */
export interface ZenithRelationChange<C extends string = string> {
  __op: "AddRelation" | "RemoveRelation";
  objects: ZenithPointer<C>[];
}

/** Who may read and write an object: a user id, `role:<name>` or `*`. */
export interface ZenithACL {
  [who: string]: { read?: boolean; write?: boolean };
}

/** The fields the server sets on every object. */
export interface ZenithServerFields {
  readonly objectId?: string;
  readonly createdAt?: Date;
  readonly updatedAt?: Date;
}

/** The names of the fields that can be read. */
export type FieldName<F> = (keyof F | keyof ZenithServerFields) & string;

/** The value of a field. */
export type FieldValue<F, K> = K extends keyof F ? F[K] : K extends keyof ZenithServerFields ? ZenithServerFields[K] : any;

/** The names of the fields that can be written: not those the server sets. */
export type WritableName<F> = Exclude<keyof F, keyof ZenithServerFields> & string;

/** What can be written in a field that reads as `V`: a pointer or a ZenithObject, and changes for a relation. */
export type WritableValue<V> = V extends ZenithRelation<infer C> ? ZenithRelationChange<C>
  : V extends ZenithPointer ? V | QueriedObject
  : V extends { __type: "Object" } ? never
  : V;

/** What a condition can name: a field, or a path inside one (`meta.color`). */
export type QueryName<F> = FieldName<F> | `${FieldName<F>}.${string}`;

/** What a field that reads as `V` is compared with: also an element of an array, or an object instead of its Pointer. */
type Compared<V> = V extends ZenithPointer<infer C> | ZenithRelation<infer C> ? ZenithPointer<C> | QueriedObject
  : V extends { __type: "Object" } ? never
  : V extends readonly (infer E)[] ? V | E
  : V extends Date ? Date | ZenithDate
  : V;

/** A ZenithObject, by what makes its Pointer. */
interface QueriedObject {
  className: string;
  objectId?: string;
  toPointer(): ZenithPointer;
}

/** The value a condition compares the field `K` with. */
export type QueryValue<F, K> = K extends keyof F | keyof ZenithServerFields ? Compared<FieldValue<F, K>> : any;

/** The fields of an object type: those of `ZenithObject<Fields>`. */
export type FieldsOf<T> = T extends { readonly attributes: Readonly<infer F> } ? F : any;
