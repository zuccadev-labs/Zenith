/**
 * GraphQL endpoint (`/graphql`) over the REST CRUD.
 *
 * Every resolver calls the CRUD trait's API (`crud.listClass`, `getObject`, `createObject`, `updateObject`,
 * `deleteObject`) with the request's context, so GraphQL never reads or writes more than `/classes` would for the
 * same caller: classes defined in the schema, CLP per operation, read and write ACL per object, `clientWhere` on
 * the query, the default ACL on create, Cloud Code triggers, API key scopes per class, and server classes (`_User`,
 * `_Session`…) and the traits' closed collections for the master key only. There is no direct database access.
 *
 * The schema is generic rather than one type per class (Parse Server's GraphQL API generates those): `get`,
 * `find`, `create`, `update` and `delete` take the class name, and objects travel as the `JSON` scalar, in the
 * same shape as the REST API. Introspection is allowed.
 *
 * Limits per request: the query text (MAX_QUERY_LENGTH), the operations it runs (MAX_ROOT_FIELDS root fields,
 * each one a CRUD call, like `/batch`) and the selection depth (MAX_DEPTH, which bounds introspection queries).
 * `GET /graphql` runs queries only; mutations go by POST.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError } from "../../core/errors.ts";
import { MAX_BATCH } from "../rest/crud.guard.ts";

/** Longest query text accepted. */
export const MAX_QUERY_LENGTH = 32 * 1024;
/** Root fields (CRUD operations) per request, as many as `/batch` accepts. */
export const MAX_ROOT_FIELDS = MAX_BATCH;
/** Deepest selection accepted (introspection of the generic schema needs about 10). */
export const MAX_DEPTH = 15;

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
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const requestError = (message: string, status = 400) => json({ errors: [{ message }] }, status);

/**
 * @barrits-trait ZenithGraphQL
 * @barrits-summary ZenithGraphQL
 * @barrits-provides graphql-routes, graphql, gqlExecutor
 * @barrits-consumes crud
 * @barrits-state schema, rootValue
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const GraphQLTrait = createTraitDescriptor({
  name: "ZenithGraphQL",
  provides: ["graphql-routes", "graphql", "gqlExecutor"],
  consumes: ["crud"],
  state: ["schema", "rootValue"],
  runtimes: ["deno"],
  summary:
    "GraphQL endpoint over the REST CRUD: get/find/create/update/delete on any class as the caller (schema, CLP, ACL, triggers), introspection, size, operation and depth limits.",
  create: (deps: Record<string, any>) => {
    const crud = deps.traits["crud"];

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

    /** Deepest selection in `doc`'s operations, following fragments (each counted once per path). */
    const depthOf = (doc: any): number => {
      const fragments = new Map<string, any>();
      for (const d of doc.definitions) {
        if (d.kind === "FragmentDefinition") fragments.set(d.name.value, d);
      }
      const walk = (set: any, depth: number, seen: Set<string>): number => {
        let max = depth;
        for (const sel of set?.selections ?? []) {
          if (sel.kind === "Field") {
            max = Math.max(
              max,
              sel.selectionSet ? walk(sel.selectionSet, depth + 1, seen) : depth + 1,
            );
          } else if (sel.kind === "InlineFragment") {
            max = Math.max(max, walk(sel.selectionSet, depth, seen));
          } else if (sel.kind === "FragmentSpread" && !seen.has(sel.name.value)) {
            const f = fragments.get(sel.name.value);
            if (f) {
              max = Math.max(max, walk(f.selectionSet, depth, new Set([...seen, sel.name.value])));
            }
          }
        }
        return max;
      };
      return Math.max(
        0,
        ...doc.definitions
          .filter((d: any) => d.kind === "OperationDefinition")
          .map((d: any) => walk(d.selectionSet, 0, new Set())),
      );
    };

    const traitApi: any = {
      schema: null as any,
      rootValue: {} as any,

      /**
       * Builds the schema. Without arguments it is the generic one over the CRUD. `customTypeDefs` replaces it,
       * with `customResolvers` as its root value; those resolvers get `{ ctx, crud }` as context and are
       * responsible for their own access checks (calling the CRUD with `ctx` keeps the /classes rules).
       */
      buildSchema: async (customTypeDefs?: string, customResolvers?: Record<string, unknown>) => {
        const graphql = await import("graphql");
        traitApi.schema = graphql.buildSchema(customTypeDefs || GENERIC_TYPE_DEFS);
        traitApi.rootValue = customTypeDefs ? (customResolvers ?? {}) : generic;
        return traitApi.schema;
      },

      /**
       * Runs `query` as `ctx` (the router's request context; the master key when omitted). With
       * `queriesOnly`, a mutation is refused. Returns the GraphQL result, with each CRUD error's Parse `code` in
       * `extensions.code`.
       */
      execute: async (
        query: string,
        variables: Record<string, any> = {},
        ctx: any = { master: true },
        opts: { queriesOnly?: boolean; operationName?: string } = {},
      ) => {
        if (!traitApi.schema) await traitApi.buildSchema();
        const graphql = await import("graphql");
        if (typeof query !== "string" || !query.trim()) {
          return { errors: [{ message: "query is required." }] };
        }
        if (query.length > MAX_QUERY_LENGTH) {
          return { errors: [{ message: `The query is longer than ${MAX_QUERY_LENGTH} bytes.` }] };
        }
        let doc;
        try {
          doc = graphql.parse(query);
        } catch (e) {
          return { errors: [{ message: (e as Error).message }] };
        }
        const invalid = graphql.validate(traitApi.schema, doc);
        if (invalid.length) return { errors: invalid.map((e) => ({ message: e.message })) };

        const operations = doc.definitions.filter((d: any) => d.kind === "OperationDefinition");
        const op: any = opts.operationName
          ? operations.find((d: any) => d.name?.value === opts.operationName)
          : operations.length === 1
          ? operations[0]
          : null;
        if (!op) return { errors: [{ message: "Name the operation to run (operationName)." }] };
        if (opts.queriesOnly && op.operation !== "query") {
          return {
            errors: [{ message: "GET /graphql runs queries only; send mutations by POST." }],
          };
        }
        if ((op.selectionSet?.selections?.length ?? 0) > MAX_ROOT_FIELDS) {
          return { errors: [{ message: `At most ${MAX_ROOT_FIELDS} operations per request.` }] };
        }
        if (depthOf(doc) > MAX_DEPTH) {
          return { errors: [{ message: `The query is nested deeper than ${MAX_DEPTH} levels.` }] };
        }

        const result: any = await graphql.execute({
          schema: traitApi.schema,
          document: doc,
          rootValue: traitApi.rootValue,
          variableValues: variables ?? {},
          operationName: opts.operationName,
          contextValue: { ctx, crud },
        });
        if (result.errors) {
          result.errors = result.errors.map((e: any) => {
            const orig = e.originalError;
            if (orig instanceof ZenithError) {
              return { message: orig.message, path: e.path, extensions: { code: orig.code } };
            }
            if (orig) console.error("[ZenithGraphQL] resolver failed:", orig);
            return {
              message: orig ? "Internal server error." : e.message,
              path: e.path,
              ...(orig ? { extensions: { code: 1 } } : {}),
            };
          });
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

    const graphql_routes = [
      {
        // Every operation goes through the CRUD as the caller; API keys per class (data:read / data:write).
        access: "user" as const,
        scope: "per-operation" as const,
        method: "POST" as const,
        path: "/graphql",
        _openapi: { summary: "GraphQL endpoint over the CRUD (as the caller)" },
        handler: async (req: Request, ctx: any) => {
          let body: any;
          try {
            body = await req.json();
          } catch (_e) {
            return requestError("The body must be JSON: { query, variables?, operationName? }.");
          }
          const variables = variablesOf(body?.variables);
          if (!variables) return requestError("variables must be an object.");
          return json(
            await traitApi.execute(body?.query, variables, ctx, {
              operationName: typeof body?.operationName === "string"
                ? body.operationName
                : undefined,
            }),
          );
        },
      },
      {
        access: "user" as const,
        scope: "per-operation" as const,
        method: "GET" as const,
        path: "/graphql",
        _openapi: { summary: "GraphQL GET endpoint (queries only)" },
        handler: async (req: Request, ctx: any) => {
          const url = new URL(req.url);
          let variables: Record<string, any> | null;
          try {
            variables = variablesOf(JSON.parse(url.searchParams.get("variables") || "{}"));
          } catch (_e) {
            variables = null;
          }
          if (!variables) return requestError("variables must be a JSON object.");
          return json(
            await traitApi.execute(url.searchParams.get("query") || "", variables, ctx, {
              queriesOnly: true,
              operationName: url.searchParams.get("operationName") || undefined,
            }),
          );
        },
      },
    ];

    return {
      "graphql-routes": graphql_routes,
      "graphql": traitApi,
      "gqlExecutor": traitApi,
    };
  },
});
