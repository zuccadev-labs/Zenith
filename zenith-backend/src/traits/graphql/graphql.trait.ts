/**
 * GraphQL endpoint (`/graphql`) over the REST CRUD.
 *
 * Every resolver calls the CRUD trait's API (`crud.listClass`, `getObject`, `createObject`, `updateObject`,
 * `deleteObject`) with the request's context, so GraphQL never reads or writes more than `/classes` would for the
 * same caller: classes defined in the schema, CLP per operation, read and write ACL per object, `clientWhere` on
 * the query, the default ACL on create, Cloud Code triggers, API key scopes per class, and server classes (`_User`,
 * `_Session`…) and the traits' closed collections for the master key only. There is no direct database access.
 *
 * It serves two schemas. The generic one has `get`, `find`, `create`, `update` and `delete`, which take the class
 * name, with objects as the `JSON` scalar in the REST API's shape. The typed one is Parse Server's, built from the
 * project's classes (parse-schema.ts; `graphql.parseSchema: false` turns it off). An operation that only uses the
 * generic names runs on the generic schema, exactly as before the typed one existed; any other, on the typed one.
 *
 * Limits per request: the query text (MAX_QUERY_LENGTH), the operations it runs (MAX_ROOT_FIELDS root fields,
 * each one a CRUD call, like `/batch`), the selection depth (MAX_DEPTH, which bounds introspection queries) and the
 * fields selected (MAX_FIELDS), all counted with fragments expanded; and, on the typed schema, the connections and
 * the objects that nested reads add (parse-operations.ts).
 * `GET /graphql` runs queries only; mutations go by POST. Without a session only a sign-in mutation runs.
 */
import { asRequest } from "../../core/context.ts";
import { describeAnswers, describeBodies, listOf, object } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError } from "../../core/errors.ts";
import { MAX_BATCH } from "../rest/crud.guard.ts";
import { wireJson } from "../../core/trait-utils.ts";
import { denied } from "../../core/router.ts";
import { callerOf } from "../rest/crud.trait.ts";
import { DEFAULT_MAX_BODY_BYTES } from "../../core/body-limit.ts";
import {
  enterAs,
  ENTERED,
  type GraphQLConfig,
  type GraphQLServer,
  onlySignsIn,
  ParseSchemas,
  readGraphQLBody,
  rootFields,
  routeSender,
} from "./parse-request.ts";
import { ParseOperations } from "./parse-operations.ts";
import { ScalarError } from "./parse-values.ts";
import { GENERIC_OPERATIONS, SIGN_IN_MUTATIONS } from "./parse-schema.ts";

/** Longest query text accepted. */
export const MAX_QUERY_LENGTH = 32 * 1024;
/** Root fields (CRUD operations) per request, as many as `/batch` accepts. */
export const MAX_ROOT_FIELDS = MAX_BATCH;
/** Deepest selection accepted (introspection of the generic schema needs about 10). */
export const MAX_DEPTH = 15;
/**
 * Fields selected per request, counting each alias and each use of a fragment (the full introspection query
 * selects about 200).
 */
export const MAX_FIELDS = 2_000;

/** The generic schema: objects of any class as JSON, through the CRUD. */
export const GENERIC_TYPE_DEFS = /* GraphQL */ `
  "Any JSON value: objects travel in the REST API's shape."
  scalar JSON

  type FindResult {
    results: [JSON!]!
    "Present when count: true was asked."
    count: Int
  }

  type Query {
    health: String
    "GET /classes/:className/:objectId"
    get(className: String!, objectId: ID!, include: String, keys: String): JSON
    "GET /classes/:className"
    find(
      className: String!
      where: JSON
      order: String
      limit: Int
      skip: Int
      include: String
      keys: String
      count: Boolean
    ): FindResult!
  }

  type Mutation {
    "POST /classes/:className"
    create(className: String!, fields: JSON!): JSON
    "PUT /classes/:className/:objectId"
    update(className: String!, objectId: ID!, fields: JSON!): JSON
    "DELETE /classes/:className/:objectId"
    delete(className: String!, objectId: ID!): Boolean
  }
`;

const json = (body: unknown, status = 200) =>
  new Response(wireJson(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const requestError = (message: string, status = 400) => json({ errors: [{ message }] }, status);

/**
 * @barrits-trait ZenithGraphQL
 * @barrits-summary ZenithGraphQL
 * @barrits-provides graphql-routes, graphql, gqlExecutor
 * @barrits-consumes crud
 * @barrits-tags uses:schema, uses:cloud, uses:storage
 * @barrits-state schema, rootValue
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const GraphQLTrait = createTraitDescriptor({
  name: "ZenithGraphQL",
  provides: ["graphql-routes", "graphql", "gqlExecutor"],
  consumes: ["crud"],
  tags: ["uses:schema", "uses:cloud", "uses:storage"],
  state: ["schema", "rootValue"],
  runtimes: ["deno"],
  summary:
    "GraphQL endpoint over the REST CRUD: Parse Server's typed schema built from the classes, and generic get/find/create/update/delete, as the caller (schema, CLP, ACL, triggers), with size, operation and depth limits.",
  create: (deps: Record<string, any>) => {
    const crud = deps.traits["crud"];
    const schemas = new ParseSchemas(deps.traits);
    let config: GraphQLConfig = {};
    let server: GraphQLServer | undefined;

    /** Each resolver gets `{ ctx }` as GraphQL context: the request's caller, passed to the CRUD as is. */
    const generic = {
      health: () => "ok",
      get: (a: any, { ctx }: any) =>
        crud.getObject(a.className, a.objectId, { include: a.include, keys: a.keys }, ctx),
      find: (a: any, { ctx }: any) =>
        crud.listClass(a.className, {
          where: a.where ?? undefined,
          order: a.order ?? undefined,
          limit: a.limit ?? undefined,
          skip: a.skip ?? undefined,
          include: a.include ?? undefined,
          keys: a.keys ?? undefined,
          count: a.count === true ? 1 : undefined,
        }, ctx),
      create: (a: any, { ctx }: any) => crud.createObject(a.className, a.fields ?? {}, ctx),
      update: (a: any, { ctx }: any) =>
        crud.updateObject(a.className, a.objectId, a.fields ?? {}, ctx),
      delete: async (a: any, { ctx }: any) => {
        await crud.deleteObject(a.className, a.objectId, ctx);
        return true;
      },
    };

    /**
     * The size of operation `op` once its fragments are expanded: its root fields (each one a CRUD call), every field
     * it selects, and its deepest selection. A fragment is measured once and reused (validation has already refused
     * fragment cycles), so a document that spreads fragments into each other costs its own size to measure, not the
     * size of its expansion. Before, root fields were counted on the operation's own selection set, so
     * `{ ... on Query { f1: find … f500: find … } }` ran 500 CRUD calls past the 50 allowed.
     */
    const measure = (doc: any, op: any): { roots: number; fields: number; depth: number } => {
      const fragments = new Map<string, any>();
      for (const d of doc.definitions) {
        if (d.kind === "FragmentDefinition") fragments.set(d.name.value, d);
      }
      type Size = { roots: number; fields: number; depth: number };
      const memo = new Map<string, Size>();
      const walk = (set: any): Size => {
        const size: Size = { roots: 0, fields: 0, depth: 0 };
        const add = (inner: Size) => {
          size.roots += inner.roots;
          size.fields += inner.fields;
          size.depth = Math.max(size.depth, inner.depth);
        };
        for (const sel of set?.selections ?? []) {
          if (sel.kind === "Field") {
            const inner = sel.selectionSet ? walk(sel.selectionSet) : { fields: 0, depth: 0 };
            size.roots += 1;
            size.fields += 1 + inner.fields;
            size.depth = Math.max(size.depth, 1 + inner.depth);
          } else if (sel.kind === "InlineFragment") {
            add(walk(sel.selectionSet));
          } else if (sel.kind === "FragmentSpread") {
            const name = sel.name.value;
            if (!memo.has(name)) {
              memo.set(name, { roots: 0, fields: 0, depth: 0 }); // a cycle (refused by validation) counts nothing
              memo.set(name, walk(fragments.get(name)?.selectionSet));
            }
            add(memo.get(name)!);
          }
        }
        return size;
      };
      return walk(op.selectionSet);
    };

    /** One GraphQL error: a refusal keeps its Parse code; what nobody meant for the client is only logged. */
    const shownError = (e: any) => {
      let orig = e.originalError;
      // The error of a variable comes inside GraphQL's own, which says where it is.
      while (orig?.name === "GraphQLError") orig = orig.originalError;
      if (orig instanceof ZenithError) {
        return {
          message: orig.message,
          path: e.path,
          extensions: { ...(orig.extra ?? {}), code: orig.code },
        };
      }
      if (orig instanceof ScalarError) return { message: e.message, path: e.path };
      // A GraphQL error of its own (a null where the type allows none) has no original one.
      if (orig) console.error("[ZenithGraphQL] resolver failed:", orig);
      return {
        message: orig ? "Internal server error." : e.message,
        path: e.path,
        ...(orig ? { extensions: { code: 1 } } : {}),
      };
    };

    const traitApi: any = {
      schema: null as any,
      rootValue: {} as any,
      /** Whether `customTypeDefs` replaced the schemas. */
      custom: false,
      /** The typed schemas (parse-request.ts): `refreshMs` and `stats`. */
      typed: schemas,

      /** The `graphql` configuration, at boot; a value of another type stops it. */
      configure: (given: GraphQLConfig | undefined) => {
        for (const [k, v] of Object.entries(given ?? {})) {
          if (!["parseSchema", "publicIntrospection"].includes(k) || typeof v !== "boolean") {
            throw new Error(
              `graphql.${k}: only parseSchema and publicIntrospection, true or false.`,
            );
          }
        }
        config = given ?? {};
      },

      /** The server's way to the other routes: sign-in, files, functions, classes and config go through them. */
      connect: (given: GraphQLServer) => {
        server = given;
      },

      /** Whether the typed schema is served. */
      hasTypedSchema: () => !traitApi.custom && config.parseSchema !== false && schemas.available,

      /**
       * Builds the schema. Without arguments it is the generic one over the CRUD. `customTypeDefs` replaces it,
       * with `customResolvers` as its root value; those resolvers get `{ ctx, crud }` as context and are
       * responsible for their own access checks (calling the CRUD with `ctx` keeps the /classes rules).
       */
      buildSchema: async (customTypeDefs?: string, customResolvers?: Record<string, unknown>) => {
        const graphql = await asRequest(() => import("graphql"));
        traitApi.schema = graphql.buildSchema(customTypeDefs || GENERIC_TYPE_DEFS);
        traitApi.rootValue = customTypeDefs ? (customResolvers ?? {}) : generic;
        traitApi.custom = !!customTypeDefs;
        return traitApi.schema;
      },

      /**
       * Runs `query` as `ctx` (the router's request context; the master key when omitted). With
       * `queriesOnly`, a mutation is refused. Returns the GraphQL result, with each CRUD error's Parse `code` in
       * `extensions.code`.
       *
       * `req` is the request it came in, for the operations that go through a REST route. With `signInOnly` (a
       * caller without a session) it answers null, and runs nothing, unless all there is to run is one sign-in
       * mutation.
       */
      execute: async (
        query: string,
        variables: Record<string, any> = {},
        ctx: any = { master: true },
        opts: {
          queriesOnly?: boolean;
          operationName?: string;
          req?: Request;
          signInOnly?: boolean;
        } = {},
      ) => {
        if (!traitApi.schema) await traitApi.buildSchema();
        const graphql = await asRequest(() => import("graphql"));
        // Without a session what is not one sign-in mutation is refused before anything is said about it.
        const refuse = (message: string) => opts.signInOnly ? null : { errors: [{ message }] };
        if (typeof query !== "string" || !query.trim()) return refuse("query is required.");
        if (query.length > MAX_QUERY_LENGTH) {
          return refuse(`The query is longer than ${MAX_QUERY_LENGTH} bytes.`);
        }
        let doc;
        try {
          doc = graphql.parse(query);
        } catch (e) {
          return refuse((e as Error).message);
        }
        const operations = doc.definitions.filter((d: any) => d.kind === "OperationDefinition");
        const op: any = opts.operationName
          ? operations.find((d: any) => d.name?.value === opts.operationName)
          : operations.length === 1
          ? operations[0]
          : null;
        const roots = op ? rootFields(doc, op) : [];
        const typedOn = traitApi.hasTypedSchema();
        if (opts.signInOnly && !(typedOn && op && onlySignsIn(op, roots))) return null;

        // Suggestions name classes and fields: only the master key, which can list them, gets them.
        const { master } = callerOf(ctx);
        const own = roots.filter((r) => r !== "__typename");
        const introspects = own.some((r) => r === "__schema" || r === "__type");
        const showsTyped = master || config.publicIntrospection === true;
        // Without the right to introspect the typed schema, `__schema` is the generic one's.
        const generically = own.every((r) =>
          GENERIC_OPERATIONS.has(r) || (r.startsWith("__") && !showsTyped)
        );
        let schema = traitApi.schema;
        let classes: any;
        let invalid = !typedOn || generically ? graphql.validate(schema, doc) : null;
        if (typedOn && (!invalid || invalid.length)) {
          const typed = await schemas.for(ctx);
          const errors = graphql.validate(typed.schema, doc, undefined, {
            hideSuggestions: !master,
          });
          // A document neither schema takes keeps the generic schema's errors when it only uses its names.
          if (!invalid || !errors.length) {
            ({ schema, classes } = typed);
            invalid = errors;
          }
        }
        if (invalid?.length) return { errors: invalid.map((e) => ({ message: e.message })) };
        if (!op) return { errors: [{ message: "Name the operation to run (operationName)." }] };
        if (opts.queriesOnly && op.operation !== "query") {
          return {
            errors: [{
              message:
                "GET /graphql runs queries only, and so does read-only access: send mutations by POST with full access.",
            }],
          };
        }
        const size = measure(doc, op);
        if (size.roots > MAX_ROOT_FIELDS) {
          return { errors: [{ message: `At most ${MAX_ROOT_FIELDS} operations per request.` }] };
        }
        if (size.depth > MAX_DEPTH) {
          return { errors: [{ message: `The query is nested deeper than ${MAX_DEPTH} levels.` }] };
        }
        if (size.fields > MAX_FIELDS) {
          return { errors: [{ message: `The query selects more than ${MAX_FIELDS} fields.` }] };
        }
        if (classes && introspects && !showsTyped) {
          return {
            errors: [{ message: "Introspection is not allowed", extensions: { code: 119 } }],
          };
        }
        if (classes && introspects && !master && own.length > 1) {
          return { errors: [{ message: "Send the introspection query on its own." }] };
        }
        if (classes && roots.length > 1 && roots.some((r) => SIGN_IN_MUTATIONS.has(r))) {
          return { errors: [{ message: "Send a sign-in mutation on its own." }] };
        }

        const result: any = await graphql.execute({
          schema,
          document: doc,
          rootValue: classes ? undefined : traitApi.rootValue,
          variableValues: variables ?? {},
          operationName: opts.operationName,
          hideSuggestions: !master,
          contextValue: classes
            ? {
              parse: new ParseOperations({
                crud,
                classes,
                ctx: opts.signInOnly ? null : ctx,
                maxWrites: MAX_ROOT_FIELDS,
                send: routeSender(server, opts.req, ctx),
                enter: async (token) => {
                  const entered = await enterAs(server, opts.req, ctx, token);
                  return entered && { ...entered, fileUrlBase: ctx?.fileUrlBase };
                },
              }),
            }
            : { ctx, crud },
        });
        if (result.errors) {
          result.errors = result.errors.map(shownError);
        }
        return result;
      },
    };

    const variablesOf = (v: unknown): Record<string, any> | null =>
      v === undefined || v === null
        ? {}
        : typeof v === "object" && !Array.isArray(v)
        ? v as Record<string, any>
        : null;

    /** `ctx` with what the CRUD and the typed schema read from the request itself. */
    const callerContext = (req: Request, ctx: any) => ({
      ...ctx,
      fileUrlBase: deps.traits["storage"]?.urlBase?.(req),
      sessionToken: ctx?.sessionToken ??
        (ctx?.apiKey ? undefined : req.headers.get("authorization")?.replace(/^Bearer\s+/i, "")),
    });

    const graphql_routes = [
      {
        // Public only for the sign-in mutations, as their REST routes: the handler refuses everything else to a
        // caller without a session, with the answer of a "user" route. Every operation goes through the CRUD or a
        // REST route as the caller; API keys per class (data:read / data:write).
        access: "public" as const,
        scope: "per-operation" as const,
        method: "POST" as const,
        path: "/graphql",
        // Queries only for read-only master access: the handler refuses its mutations.
        readOnly: true,
        // The handler bounds it: a form with files may be as large as a file.
        maxBodyBytes: "own" as const,
        _openapi: {
          summary: "GraphQL sobre el CRUD",
          description:
            "Con los permisos de quien llama. Sin sesión solo acepta una mutación de alta o de inicio de sesión.",
        },
        handler: async (req: Request, ctx: any) => {
          const refusal = denied("user", ctx ?? {}, "per-operation");
          const maxBody = server?.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
          const uploads = refusal ? 0 : deps.traits["storage"]?.uploadPolicy?.()?.maxBytes ?? 0;
          let body: any;
          try {
            body = await readGraphQLBody(req, maxBody, uploads);
          } catch (e) {
            if (refusal) return refusal;
            if (e instanceof ZenithError) throw e;
            return requestError(
              "The body must be JSON: { query, variables?, operationName? }, or a multipart form with files.",
            );
          }
          const variables = variablesOf(body?.variables);
          if (!variables) return refusal ?? requestError("variables must be an object.");
          const result = await traitApi.execute(body?.query, variables, callerContext(req, ctx), {
            ...(ctx?.readOnly ? { queriesOnly: true } : {}),
            ...(refusal ? { signInOnly: true } : {}),
            operationName: typeof body?.operationName === "string" ? body.operationName : undefined,
            req,
          });
          return result === null ? refusal! : json(result);
        },
      },
      {
        access: "user" as const,
        scope: "per-operation" as const,
        method: "GET" as const,
        path: "/graphql",
        readOnly: true,
        _openapi: { summary: "GraphQL por GET", description: "Solo consultas." },
        handler: async (req: Request, ctx: any) => {
          ctx?.[ENTERED]?.(ctx);
          const url = new URL(req.url);
          let variables: Record<string, any> | null;
          try {
            variables = variablesOf(JSON.parse(url.searchParams.get("variables") || "{}"));
          } catch (_e) {
            variables = null;
          }
          if (!variables) return requestError("variables must be a JSON object.");
          return json(
            await traitApi.execute(
              url.searchParams.get("query") || "",
              variables,
              callerContext(req, ctx),
              {
                queriesOnly: true,
                operationName: url.searchParams.get("operationName") || undefined,
                req,
              },
            ),
          );
        },
      },
    ];

    describeBodies(graphql_routes, {
      "POST /graphql": object({ query: "string!", variables: "object", operationName: "string" }),
    });

    const answer = object({
      data: { type: ["object", "null"], description: "Lo que pide la consulta" },
      errors: listOf(
        object({
          message: "string!",
          locations: "array",
          path: "array",
          extensions: "object Con code, el código de Parse",
        }),
        "GraphQL responde 200 también cuando un campo falla",
      ),
      extensions: "object",
    });
    describeAnswers(graphql_routes, {
      "POST /graphql": { 200: answer, 400: answer },
      "GET /graphql": { 200: answer, 400: answer },
    });

    return {
      "graphql-routes": graphql_routes,
      "graphql": traitApi,
      "gqlExecutor": traitApi,
    };
  },
});
