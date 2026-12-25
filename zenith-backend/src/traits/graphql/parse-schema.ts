/**
 * Parse Server's GraphQL schema, built from the project's classes: per class an object type, `get` and `find`
 * queries, `create`, `update` and `delete` mutations, Relay connections, typed `where` and order enums; and the
 * users, files, Cloud Code, classes and config operations. Names, arguments and types are those of parse-server
 * (tests/unit/graphql-parse-parity.test.ts compares them with its introspection).
 *
 * This file only builds types. What an operation does is in the {@link ParseOperations} of its request
 * (parse-operations.ts), which goes through the CRUD and the REST routes.
 */
import type {
  GraphQLEnumType,
  GraphQLFieldConfig,
  GraphQLInputObjectType,
  GraphQLInputType,
  GraphQLNamedType,
  GraphQLObjectType,
  GraphQLOutputType,
  GraphQLResolveInfo,
  GraphQLScalarType,
  GraphQLSchema,
} from "graphql";
import pluralize from "pluralize";
import type { ParseOperations } from "./parse-operations.ts";
import { type ParseClass, SCALARS, shownAcl, shownValue, toGlobalId } from "./parse-values.ts";

type Doc = Record<string, any>;
type GraphQL = typeof import("graphql");
type Field = GraphQLFieldConfig<any, { parse: ParseOperations }>;

/** The class an object of the `node` query belongs to. */
export const NODE_CLASS: unique symbol = Symbol("zenith.graphql.class");

/** Mutations that anyone may send without a session, as over REST: they reach the sign-in routes and no other. */
export const SIGN_IN_MUTATIONS: ReadonlySet<string> = new Set([
  "signUp",
  "logIn",
  "logInWith",
  "resetPassword",
  "confirmResetPassword",
  "sendVerificationEmail",
]);

/** The operations of the generic schema (graphql.trait.ts). */
export const GENERIC_OPERATIONS: ReadonlySet<string> = new Set([
  "health",
  "get",
  "find",
  "create",
  "update",
  "delete",
]);

const NAME = /^(?!__)[A-Za-z_][A-Za-z0-9_]*$/;
/** Whether `name` can be a field, or a value of an enum, of a GraphQL schema. */
export const isGraphQLName = (name: string): boolean =>
  NAME.test(name) && !["true", "false", "null"].includes(name);

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** The names a class gets in the schema; a query that is not there collided with another. */
export interface ClassNames {
  type: string;
  get?: string;
  find?: string;
}

/** The types that every schema has: a class cannot take their names. */
const FIXED_TYPES = new Set([
  ...["String", "Boolean", "Int", "Float", "ID", "Query", "Mutation", "Subscription"],
  ...Object.keys(SCALARS),
  ...["Node", "PageInfo", "ParseObject", "ArrayResult", "Element", "Viewer", "Class", "FileInfo"],
  ...["ReadPreference", "ReadOptionsInput", "ACL", "PublicACL", "UserACL", "RoleACL", "ACLInput"],
  ...["PublicACLInput", "UserACLInput", "RoleACLInput", "GeoPoint", "GeoPointInput", "FileInput"],
  ...["SelectInput", "SubqueryInput", "KeyValueInput", "TextInput", "SearchInput", "BoxInput"],
  ...["WithinInput", "CenterSphereInput", "GeoWithinInput", "GeoIntersectsInput", "ConfigValue"],
  ...["Id", "String", "Number", "Boolean", "Array", "Object", "Date", "Bytes", "File", "GeoPoint"]
    .map((t) => `${t}WhereInput`),
  "PolygonWhereInput",
  ...["SignUp", "LogIn", "LogInWith", "LogOut", "ResetPassword", "ConfirmResetPassword"]
    .flatMap((m) => [`${m}Input`, `${m}Payload`]),
  ...["SendVerificationEmail", "Challenge", "CreateFile", "CallCloudCode", "CreateClass"]
    .flatMap((m) => [`${m}Input`, `${m}Payload`]),
  ...["UpdateClass", "DeleteClass", "UpdateCloudConfig"]
    .flatMap((m) => [`${m}Input`, `${m}Payload`]),
  ...["UserLoginWithInput", "CloudCodeFunction", "SchemaField", "SchemaFieldInput"],
  ...["SchemaFieldsInput", "PointerFieldInput", "RelationFieldInput", "SchemaACLField"],
  ...["String", "Number", "Boolean", "Array", "Object", "Date", "File", "GeoPoint", "Polygon"]
    .flatMap((t) => [`Schema${t}Field`, `Schema${t}FieldInput`]),
  ...["SchemaBytesField", "SchemaBytesFieldInput", "SchemaPointerField", "SchemaRelationField"],
]);
const FIXED_QUERIES = ["health", "viewer", "class", "classes", "cloudConfig", "node"];

/**
 * The names of every class, first come first served in Parse's order (the server's classes, then alphabetically).
 * A class whose types would take a name already in use is left out, and `left` says why; the generic operations
 * still serve it. Computed over all the classes, whoever asks: a name means the same class to every caller.
 */
export function classNames(
  classes: Iterable<string>,
): { names: Map<string, ClassNames>; left: string[] } {
  const names = new Map<string, ClassNames>();
  const left: string[] = [];
  const types = new Set(FIXED_TYPES);
  const queries = new Set(FIXED_QUERIES);
  const server = (c: string) => c.startsWith("_") ? 0 : 1;
  const sorted = [...new Set(classes)].sort((a, b) =>
    server(a) - server(b) || (a < b ? -1 : a > b ? 1 : 0)
  );
  for (const className of sorted) {
    const base = className.replace(/^_/, "");
    const type = base.charAt(0).toUpperCase() + base.slice(1);
    const own = [
      ...["", "PointerInput", "RelationInput", "WhereInput", "RelationWhereInput", "Order", "Edge"],
      "Connection",
    ].map((suffix) => `${type}${suffix}`);
    for (const op of ["Create", "Update", "Delete"]) {
      own.push(`${op}${type}Input`, `${op}${type}Payload`);
    }
    own.push(`Create${type}FieldsInput`, `Update${type}FieldsInput`);
    const taken = own.find((n) => types.has(n));
    if (!isGraphQLName(type) || taken) {
      left.push(
        taken
          ? `class ${className}: the type ${taken} already exists`
          : `class ${className}: not a GraphQL name`,
      );
      continue;
    }
    for (const n of own) types.add(n);
    const entry: ClassNames = { type };
    const get = lowerFirst(type);
    for (const [kind, name] of [["get", get], ["find", pluralize(get)]] as const) {
      if (queries.has(name)) left.push(`query ${name} of class ${className}: the name is taken`);
      else {
        queries.add(name);
        entry[kind] = name;
      }
    }
    names.set(className, entry);
  }
  return { names, left };
}

/** What {@link buildParseSchema} builds a schema from. */
export interface SchemaInput {
  /** The classes the caller may use, with every field, and the closed ones that those point to. */
  classes: readonly ParseClass[];
  /** `classNames` of the whole project. */
  names: ReadonlyMap<string, ClassNames>;
  /** The Cloud Code functions the caller may call. */
  functions?: readonly string[];
  /** Fields that may be missing from what the caller reads although they are required (protected fields). */
  protectedFields?: ReadonlyMap<string, ReadonlySet<string>>;
}

const BASE_FIELDS: ParseClass["fields"] = {
  objectId: { type: "String" },
  createdAt: { type: "Date" },
  updatedAt: { type: "Date" },
  ACL: { type: "ACL" },
};
const isBase = (f: string) => Object.hasOwn(BASE_FIELDS, f);
/** Field types a client writes, in the order and with the names of `createClass`. */
const ADD_FIELDS: Record<string, string> = {
  String: "addStrings",
  Number: "addNumbers",
  Boolean: "addBooleans",
  Array: "addArrays",
  Object: "addObjects",
  Date: "addDates",
  File: "addFiles",
  GeoPoint: "addGeoPoint",
  Polygon: "addPolygons",
  Bytes: "addBytes",
  Pointer: "addPointers",
  Relation: "addRelations",
};

/** The `fields` of a class for `/schemas`, from the SchemaFieldsInput of `createClass` or `updateClass`. */
export function restSchemaFields(input: Doc | null | undefined): Doc {
  const out: Doc = {};
  for (const [type, key] of Object.entries(ADD_FIELDS)) {
    for (const f of [input?.[key] ?? []].flat()) {
      out[f.name] = { type, ...(f.targetClassName ? { targetClass: f.targetClassName } : {}) };
    }
  }
  for (const f of input?.remove ?? []) out[f.name] = { __op: "Delete" };
  return out;
}

/** Builds the schema. Synchronous: the caller caches it (graphql.trait.ts). */
export function buildParseSchema(g: GraphQL, input: SchemaInput): GraphQLSchema {
  const { GraphQLString, GraphQLFloat, GraphQLInt, GraphQLBoolean, GraphQLID } = g;
  const nn = (t: any) => new g.GraphQLNonNull(t);
  const list = (t: any) => new g.GraphQLList(t);
  const listOf = (t: any) => list(nn(t));
  const extra: GraphQLNamedType[] = [];
  const object = (name: string, fields: any, interfaces?: any[]) =>
    new g.GraphQLObjectType({ name, fields, interfaces });
  const inputObject = (name: string, fields: any, description?: string) =>
    new g.GraphQLInputObjectType({ name, fields, description });
  const scalar = Object.fromEntries(
    Object.entries(SCALARS).map(([name, s]) => [
      name,
      new g.GraphQLScalarType({ name, ...s } as any),
    ]),
  ) as Record<string, GraphQLScalarType>;

  // ── Shared types ──
  const readOptions = inputObject("ReadOptionsInput", () => {
    const type = new g.GraphQLEnumType({
      name: "ReadPreference",
      values: Object.fromEntries(
        ["PRIMARY", "PRIMARY_PREFERRED", "SECONDARY", "SECONDARY_PREFERRED", "NEAREST"]
          .map((v) => [v, {}]),
      ),
    });
    return {
      readPreference: { type },
      includeReadPreference: { type },
      subqueryReadPreference: { type },
    };
  }, "Accepted for compatibility: the server chooses where it reads from.");
  const geoPoint = object("GeoPoint", {
    latitude: { type: nn(GraphQLFloat) },
    longitude: { type: nn(GraphQLFloat) },
  });
  const geoPointInput = inputObject("GeoPointInput", {
    latitude: { type: nn(GraphQLFloat) },
    longitude: { type: nn(GraphQLFloat) },
  });
  const fileInfo = object("FileInfo", {
    name: { type: nn(GraphQLString) },
    url: { type: nn(GraphQLString) },
  });
  const fileInput = inputObject("FileInput", {
    file: { type: scalar.File },
    upload: { type: scalar.Upload },
  });
  const rights = { read: { type: nn(GraphQLBoolean) }, write: { type: nn(GraphQLBoolean) } };
  const aclType = object("ACL", {
    users: { type: listOf(object("UserACL", { userId: { type: nn(GraphQLID) }, ...rights })) },
    roles: { type: listOf(object("RoleACL", { roleName: { type: nn(GraphQLID) }, ...rights })) },
    public: {
      type: object("PublicACL", {
        read: { type: GraphQLBoolean },
        write: { type: GraphQLBoolean },
      }),
    },
  });
  const aclInput = inputObject("ACLInput", {
    users: {
      type: listOf(inputObject("UserACLInput", { userId: { type: nn(GraphQLID) }, ...rights })),
    },
    roles: {
      type: listOf(
        inputObject("RoleACLInput", { roleName: { type: nn(GraphQLString) }, ...rights }),
      ),
    },
    public: { type: inputObject("PublicACLInput", rights) },
  });
  const node = new g.GraphQLInterfaceType({
    name: "Node",
    fields: { id: { type: nn(GraphQLID) } },
    resolveType: (o: any) => input.names.get(o?.[NODE_CLASS])?.type,
  });
  const parseObject = new g.GraphQLInterfaceType({
    name: "ParseObject",
    fields: {
      objectId: { type: nn(GraphQLID) },
      createdAt: { type: nn(scalar.Date) },
      updatedAt: { type: nn(scalar.Date) },
      ACL: { type: nn(aclType) },
    },
  });
  const pageInfo = object("PageInfo", {
    hasNextPage: { type: nn(GraphQLBoolean) },
    hasPreviousPage: { type: nn(GraphQLBoolean) },
    startCursor: { type: GraphQLString },
    endCursor: { type: GraphQLString },
  });
  const element = object("Element", { value: { type: nn(scalar.Any) } });

  // ── Typed constraints ──
  const select = inputObject("SelectInput", {
    query: {
      type: nn(inputObject("SubqueryInput", {
        className: { type: nn(GraphQLString) },
        where: { type: nn(scalar.Object) },
      })),
    },
    key: { type: nn(GraphQLString) },
  });
  const comparisons = (type: GraphQLInputType, order = true, lists = true) => ({
    equalTo: { type },
    notEqualTo: { type },
    ...(order
      ? {
        lessThan: { type },
        lessThanOrEqualTo: { type },
        greaterThan: { type },
        greaterThanOrEqualTo: { type },
      }
      : {}),
    ...(lists ? { in: { type: list(type) }, notIn: { type: list(type) } } : {}),
    exists: { type: GraphQLBoolean },
    inQueryKey: { type: select },
    notInQueryKey: { type: select },
  });
  const regex = { matchesRegex: { type: GraphQLString }, options: { type: GraphQLString } };
  const exists = { exists: { type: GraphQLBoolean } };
  const keyValue = inputObject("KeyValueInput", {
    key: { type: nn(GraphQLString) },
    value: { type: nn(scalar.Any) },
  });
  const whereInput = (name: string, fields: any) => inputObject(`${name}WhereInput`, fields);
  const WHERE: Record<string, GraphQLInputObjectType> = {
    Id: whereInput("Id", comparisons(GraphQLID)),
    String: whereInput("String", {
      ...comparisons(GraphQLString),
      ...regex,
      text: {
        type: inputObject("TextInput", {
          search: {
            type: nn(inputObject("SearchInput", {
              term: { type: nn(GraphQLString) },
              language: { type: GraphQLString },
              caseSensitive: { type: GraphQLBoolean },
              diacriticSensitive: { type: GraphQLBoolean },
            })),
          },
        }),
      },
    }),
    Number: whereInput("Number", comparisons(GraphQLFloat)),
    Boolean: whereInput("Boolean", comparisons(GraphQLBoolean, false, false)),
    Array: whereInput("Array", {
      ...comparisons(scalar.Any),
      containedBy: { type: list(scalar.Any) },
      contains: { type: list(scalar.Any) },
    }),
    Object: whereInput("Object", comparisons(keyValue)),
    Date: whereInput("Date", comparisons(scalar.Date)),
    Bytes: whereInput("Bytes", comparisons(scalar.Bytes)),
    File: whereInput("File", { ...comparisons(scalar.File), ...regex }),
    GeoPoint: whereInput("GeoPoint", {
      ...exists,
      nearSphere: { type: geoPointInput },
      maxDistance: { type: GraphQLFloat },
      maxDistanceInRadians: { type: GraphQLFloat },
      maxDistanceInMiles: { type: GraphQLFloat },
      maxDistanceInKilometers: { type: GraphQLFloat },
      within: {
        type: inputObject("WithinInput", {
          box: {
            type: nn(inputObject("BoxInput", {
              bottomLeft: { type: nn(geoPointInput) },
              upperRight: { type: nn(geoPointInput) },
            })),
          },
        }),
      },
      geoWithin: {
        type: inputObject("GeoWithinInput", {
          polygon: { type: listOf(geoPointInput) },
          centerSphere: {
            type: inputObject("CenterSphereInput", {
              center: { type: nn(geoPointInput) },
              distance: { type: nn(GraphQLFloat) },
            }),
          },
        }),
      },
    }),
    Polygon: whereInput("Polygon", {
      ...exists,
      geoIntersects: {
        type: inputObject("GeoIntersectsInput", { point: { type: geoPointInput } }),
      },
    }),
  };
  WHERE.ACL = WHERE.Object;
  // Parse has them all, whether a class uses them or not.
  extra.push(...Object.values(WHERE), element);

  const SCALAR_OUT: Record<string, GraphQLOutputType> = {
    String: GraphQLString,
    Number: GraphQLFloat,
    Boolean: GraphQLBoolean,
    Object: scalar.Object,
    Date: scalar.Date,
    File: fileInfo,
    GeoPoint: geoPoint,
    Polygon: listOf(geoPoint),
    Bytes: scalar.Bytes,
    ACL: nn(aclType),
  };
  const SCALAR_IN: Record<string, GraphQLInputType> = {
    ...(SCALAR_OUT as any),
    File: fileInput,
    GeoPoint: geoPointInput,
    Polygon: listOf(geoPointInput),
    Array: list(scalar.Any),
    ACL: aclInput,
  };

  // ── One class ──
  interface ClassTypes {
    className: string;
    names: ClassNames;
    closed: boolean;
    out: GraphQLObjectType;
    connection: GraphQLObjectType;
    where: GraphQLInputObjectType;
    order: GraphQLEnumType;
    create: GraphQLInputObjectType;
    update: GraphQLInputObjectType;
    pointer: GraphQLInputObjectType;
    relation: GraphQLInputObjectType;
    relationWhere: GraphQLInputObjectType;
  }
  const types = new Map<string, ClassTypes>();

  /** The arguments of every query that returns a connection of the class. */
  const findArgs = (c: ClassTypes) => ({
    where: { type: c.where },
    order: { type: listOf(c.order) },
    skip: { type: GraphQLInt },
    after: { type: GraphQLString },
    first: { type: GraphQLInt },
    before: { type: GraphQLString },
    last: { type: GraphQLInt },
    options: { type: readOptions },
  });

  const classTypes = (def: ParseClass, names: ClassNames): ClassTypes => {
    const { className, closed = false } = def;
    const name = names.type;
    const fields = Object.entries({ ...BASE_FIELDS, ...def.fields })
      .filter(([f, d]) =>
        f !== "id" && isGraphQLName(f) && (d.type in SCALAR_IN || d.targetClass) &&
        !(className === "_User" && f.startsWith("_auth_data_"))
      )
      .sort(([a], [b]) => (a < b ? -1 : 1));
    /** The input fields of a create or an update. */
    const writable = (creating: boolean) => () => {
      const out: Doc = {};
      for (const [f, d] of fields) {
        if (f !== "ACL" && isBase(f)) continue;
        const target = d.targetClass ? types.get(d.targetClass) : undefined;
        const type = d.type === "Pointer"
          ? target?.pointer ?? scalar.Object
          : d.type === "Relation"
          ? target?.relation ?? scalar.Object
          : SCALAR_IN[d.type];
        out[f] = { type: creating && d.required ? nn(type) : type };
      }
      return out;
    };
    const self: ClassTypes = {
      className,
      names,
      closed,
      create: inputObject(`Create${name}FieldsInput`, writable(true)),
      update: inputObject(`Update${name}FieldsInput`, writable(false)),
      pointer: inputObject(`${name}PointerInput`, () => ({
        link: { type: GraphQLID },
        ...(closed ? {} : { createAndLink: { type: self.create } }),
      })),
      relation: inputObject(`${name}RelationInput`, () => ({
        add: { type: listOf(GraphQLID) },
        remove: { type: listOf(GraphQLID) },
        ...(closed ? {} : { createAndAdd: { type: listOf(self.create) } }),
      })),
      where: inputObject(`${name}WhereInput`, () => {
        const out: Doc = { id: { type: WHERE.Id } };
        for (const [f, d] of fields) {
          const target = d.targetClass ? types.get(d.targetClass) : undefined;
          const type = f === "objectId"
            ? WHERE.Id
            : d.type === "Pointer" || d.type === "Relation"
            ? target?.relationWhere
            : WHERE[d.type];
          if (type) out[f] = { type };
        }
        for (const op of ["OR", "AND", "NOR"]) out[op] = { type: listOf(self.where) };
        return out;
      }),
      relationWhere: inputObject(`${name}RelationWhereInput`, () => ({
        have: { type: self.where },
        haveNot: { type: self.where },
        exists: { type: GraphQLBoolean },
      })),
      order: new g.GraphQLEnumType({
        name: `${name}Order`,
        values: Object.fromEntries(
          ["id", ...fields.map(([f]) => f)].flatMap((f) => {
            const key = f === "id" ? "objectId" : f;
            return [[`${f}_ASC`, { value: key }], [`${f}_DESC`, { value: `-${key}` }]];
          }),
        ),
      }),
      out: object(name, () => {
        const out: Record<string, Field> = {
          id: { type: nn(GraphQLID), resolve: (o) => toGlobalId(className, o.objectId) },
          objectId: { type: nn(GraphQLID) },
        };
        for (const [f, d] of fields) {
          if (f === "objectId" || (className === "_User" && f === "password")) continue;
          const target = d.targetClass ? types.get(d.targetClass) : undefined;
          let type: GraphQLOutputType = SCALAR_OUT[d.type];
          let config: Partial<Field> = { resolve: (o) => shownValue(d.type, o[f]) };
          if (d.type === "Pointer") type = target?.out ?? scalar.Object;
          else if (d.type === "Relation") {
            type = nn(target?.connection ?? scalar.Object);
            if (target) {
              config = {
                args: findArgs(target),
                resolve: (o, args, c, info) =>
                  c.parse.related(d.targetClass!, className, o.objectId, f, args, info),
              };
            }
          } else if (d.type === "Array") {
            type = list(arrayResult);
          } else if (f === "ACL") {
            // An object the caller may not read is only a pointer: it says nothing about who can.
            config = { resolve: (o) => o.__type === "Pointer" ? null : shownAcl(o.ACL) };
          }
          const required = d.required && !input.protectedFields?.get(className)?.has(f);
          const always = f === "createdAt" || f === "updatedAt" || required;
          out[f] = {
            ...config,
            type: always && !(type instanceof g.GraphQLNonNull) ? nn(type) : type,
          };
        }
        if (className === "_User" && out.authData) {
          out.authDataResponse = { type: scalar.Object };
        }
        return out;
      }, [parseObject, node]),
      connection: object(`${name}Connection`, () => ({
        pageInfo: { type: nn(pageInfo) },
        edges: {
          type: list(object(`${name}Edge`, () => ({
            node: { type: self.out },
            cursor: { type: nn(GraphQLString) },
          }))),
        },
        count: { type: nn(GraphQLInt) },
      })),
    };
    return self;
  };

  for (const def of input.classes) {
    const names = input.names.get(def.className);
    if (names) {
      types.set(def.className, classTypes(def, names));
    }
  }
  const open = [...types.values()].filter((t) => !t.closed);
  const arrayResult = new g.GraphQLUnionType({
    name: "ArrayResult",
    types: () => [element, ...open.map((t) => t.out)],
    // An object the query did not include is still its pointer, as an Element.
    resolveType: (v: any) => {
      const t = v?.__type === "Object" ? types.get(v.className) : undefined;
      return t && !t.closed ? t.names.type : "Element";
    },
  });
  element.getFields().value.resolve = (v: any) => v;

  // ── Queries and mutations ──
  const queries: Record<string, Field> = {};
  const mutations: Record<string, Field> = {};
  /** A Relay mutation: one `input`, and `clientMutationId` back. */
  const mutation = (
    name: string,
    inputFields: any,
    outputFields: any,
    run: (parse: ParseOperations, args: Doc, info: GraphQLResolveInfo) => unknown,
  ) => {
    const type = name.charAt(0).toUpperCase() + name.slice(1);
    const id = { clientMutationId: { type: GraphQLString } };
    mutations[name] = {
      type: object(`${type}Payload`, () => ({ ...outputFields, ...id })),
      args: { input: { type: nn(inputObject(`${type}Input`, () => ({ ...inputFields, ...id }))) } },
      resolve: async (_o, args, c, info) => ({
        ...await run(c.parse, args.input, info) as Doc,
        clientMutationId: args.input.clientMutationId,
      }),
    };
  };

  for (const t of open) {
    const { className, names } = t;
    // As in Parse, a class has all its types even if no field uses them.
    extra.push(t.connection, t.where, t.order, t.pointer, t.relation, t.relationWhere);
    const id = { type: nn(GraphQLID) };
    if (names.get) {
      queries[names.get] = {
        type: nn(t.out),
        args: { id, options: { type: readOptions } },
        resolve: (_o, args, c, info) => c.parse.get(className, args.id, info),
      };
    }
    if (names.find) {
      queries[names.find] = {
        type: nn(t.connection),
        args: findArgs(t),
        resolve: (_o, args, c, info) => c.parse.find(className, args, info),
      };
    }
    const one = lowerFirst(names.type);
    const result = { [one]: { type: nn(t.out) } };
    mutation(
      `create${names.type}`,
      { fields: { type: t.create } },
      result,
      async (p, a, info) => ({ [one]: await p.create(className, a.fields, info, one) }),
    );
    mutation(
      `update${names.type}`,
      { id, fields: { type: t.update } },
      result,
      async (p, a, info) => ({ [one]: await p.update(className, a.id, a.fields, info, one) }),
    );
    mutation(
      `delete${names.type}`,
      { id },
      result,
      async (p, a, info) => ({ [one]: await p.remove(className, a.id, info, one) }),
    );
  }

  queries.node = {
    type: node,
    args: { id: { type: nn(GraphQLID) } },
    resolve: (_o, args, c, info) => c.parse.node(args.id, info),
  };
  queries.health = { type: nn(GraphQLBoolean), resolve: () => true };

  const user = types.get("_User");
  if (user && !user.closed) {
    const viewer = object("Viewer", {
      sessionToken: { type: nn(GraphQLString) },
      user: { type: nn(user.out) },
    });
    const out = { viewer: { type: nn(viewer) } };
    const ok = { ok: { type: nn(GraphQLBoolean) } };
    const text = { type: nn(GraphQLString) };
    queries.viewer = { type: nn(viewer), resolve: (_o, _a, c, info) => c.parse.viewer(info) };
    mutation(
      "signUp",
      { fields: { type: user.create } },
      out,
      async (p, a, info) => ({ viewer: await p.signUp(a.fields, undefined, info) }),
    );
    mutation(
      "logInWith",
      {
        authData: { type: nn(scalar.Object) },
        fields: {
          type: inputObject("UserLoginWithInput", () =>
            Object.fromEntries(
              Object.entries(user.create.getFields())
                .filter(([f]) => !["password", "username", "authData"].includes(f))
                .map(([f, d]) => [f, { type: d.type }]),
            )),
        },
      },
      out,
      async (p, a, info) => ({ viewer: await p.signUp(a.fields, a.authData, info) }),
    );
    mutation(
      "logIn",
      { username: text, password: text, authData: { type: scalar.Object } },
      out,
      async (p, a, info) => ({ viewer: await p.logIn(a, info) }),
    );
    mutation("logOut", {}, ok, (p) => p.logOut());
    mutation("resetPassword", { email: text }, ok, (p, a) => p.resetPassword(a));
    mutation(
      "confirmResetPassword",
      { username: text, password: text, token: text },
      ok,
      (p, a) => p.confirmResetPassword(a),
    );
    mutation("sendVerificationEmail", { email: text }, ok, (p, a) => p.sendVerificationEmail(a));
  }

  mutation(
    "createFile",
    { upload: { type: nn(scalar.Upload) } },
    { fileInfo: { type: nn(fileInfo) } },
    async (p, a) => ({ fileInfo: await p.upload(a.upload) }),
  );
  if (input.functions?.length) {
    mutation(
      "callCloudCode",
      {
        functionName: {
          type: nn(
            new g.GraphQLEnumType({
              name: "CloudCodeFunction",
              values: Object.fromEntries(input.functions.map((f) => [f, { value: f }])),
            }),
          ),
        },
        params: { type: scalar.Object },
      },
      { result: { type: scalar.Any } },
      async (p, a) => ({ result: await p.callFunction(a.functionName, a.params) }),
    );
  }

  // ── Classes and config: the master key's, as their REST routes ──
  const string = { name: { type: nn(GraphQLString) } };
  const target = { ...string, targetClassName: { type: nn(GraphQLString) } };
  const schemaField = new g.GraphQLInterfaceType({
    name: "SchemaField",
    fields: string,
    resolveType: (f: any) => `Schema${f.type}Field`,
  });
  const fieldInputs: Doc = {};
  for (const [type, key] of Object.entries(ADD_FIELDS)) {
    const pointing = type === "Pointer" || type === "Relation";
    extra.push(object(`Schema${type}Field`, pointing ? target : string, [schemaField]));
    const t = pointing
      ? inputObject(`${type}FieldInput`, target)
      : inputObject(`Schema${type}FieldInput`, string);
    // A class has one GeoPoint at most.
    fieldInputs[key] = { type: type === "GeoPoint" ? t : listOf(t) };
  }
  extra.push(object("SchemaACLField", string, [schemaField]));
  fieldInputs.remove = { type: listOf(inputObject("SchemaFieldInput", string)) };
  const schemaFields = { type: inputObject("SchemaFieldsInput", fieldInputs) };
  const classType = object("Class", { ...string, schemaFields: { type: nn(listOf(schemaField)) } });
  const oneClass = { class: { type: nn(classType) } };
  queries.class = {
    type: nn(classType),
    args: string,
    resolve: (_o, args, c) => c.parse.classSchema(args.name),
  };
  queries.classes = { type: nn(listOf(classType)), resolve: (_o, _a, c) => c.parse.classSchemas() };
  mutation(
    "createClass",
    { ...string, schemaFields },
    oneClass,
    async (p, a) => ({ class: await p.createClass(a.name, restSchemaFields(a.schemaFields)) }),
  );
  mutation(
    "updateClass",
    { ...string, schemaFields },
    oneClass,
    async (p, a) => ({ class: await p.updateClass(a.name, restSchemaFields(a.schemaFields)) }),
  );
  mutation(
    "deleteClass",
    string,
    oneClass,
    async (p, a) => ({ class: await p.deleteClass(a.name) }),
  );
  const configValue = object("ConfigValue", {
    value: { type: GraphQLString },
    isMasterKeyOnly: { type: GraphQLBoolean },
  });
  const paramName = { type: nn(GraphQLString) };
  queries.cloudConfig = {
    type: nn(configValue),
    args: { paramName },
    resolve: (_o, args, c) => c.parse.configValue(args.paramName),
  };
  mutation(
    "updateCloudConfig",
    {
      paramName,
      value: { type: nn(GraphQLString) },
      isMasterKeyOnly: { type: GraphQLBoolean, default: { value: false } },
    },
    { cloudConfig: { type: nn(configValue) } },
    async (p, a) => ({ cloudConfig: await p.updateConfig(a) }),
  );

  addGenericOperations();
  return new g.GraphQLSchema({
    query: new g.GraphQLObjectType({ name: "Query", fields: queries }),
    mutation: new g.GraphQLObjectType({ name: "Mutation", fields: mutations }),
    types: extra,
  });

  /**
   * The generic operations next to the typed ones, so a client that introspects the schema sees all it can send
   * and one document can use both. A class that has one of their names keeps it (a class `Get` has a query `get`).
   */
  function addGenericOperations() {
    const names = [...input.names.values()];
    if (names.some((n) => n.type === "JSON" || n.type === "FindResult")) return;
    const taken = new Set(names.flatMap((n) => [n.get, n.find]));
    const json = new g.GraphQLScalarType({
      name: "JSON",
      description: "Any JSON value: objects travel in the REST API's shape.",
      parseValue: SCALARS.Any.parseValue,
      serialize: SCALARS.Any.serialize,
    } as any);
    const className = { type: nn(GraphQLString) };
    const objectId = { type: nn(GraphQLID) };
    const s = { type: GraphQLString };
    const i = { type: GraphQLInt };
    const run = (name: string): Field["resolve"] => (_o, args, c) => c.parse.generic(name, args);
    if (!taken.has("get")) {
      queries.get = {
        type: json,
        args: { className, objectId, include: s, keys: s },
        resolve: run("get"),
      };
    }
    if (!taken.has("find")) {
      queries.find = {
        type: nn(object("FindResult", {
          results: { type: nn(listOf(json)) },
          count: i,
        })),
        args: {
          className,
          where: { type: json },
          order: s,
          limit: i,
          skip: i,
          include: s,
          keys: s,
          count: { type: GraphQLBoolean },
        },
        resolve: run("find"),
      };
    }
    const fields = { type: nn(json) };
    mutations.create = { type: json, args: { className, fields }, resolve: run("create") };
    mutations.update = {
      type: json,
      args: { className, objectId, fields },
      resolve: run("update"),
    };
    mutations.delete = {
      type: GraphQLBoolean,
      args: { className, objectId },
      resolve: run("delete"),
    };
  }
}
