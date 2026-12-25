/**
 * `/push_audiences`: saved queries over `_Installation`, as Parse Server keeps them for its dashboard (`_Audience`).
 * The query is stored as text and answered as an object. All the routes need the master key.
 */
import {
  describeAnswers,
  describeBodies,
  empty,
  free,
  listOf,
  object,
} from "../../core/openapi-body.ts";
import { ZenithErrors } from "../../core/errors.ts";
import { pickFields } from "../../core/fields.ts";
import {
  errRes,
  findPage,
  jsonObject,
  jsonRes,
  parsePage,
  queryParams,
} from "../../core/trait-utils.ts";

type Doc = Record<string, any>;

export const AUDIENCE_CLASS = "_Audience";

/** A body's fields, checked; `query` may come as an object or, as the Parse dashboard sends it, as JSON text. */
function fieldsOf(body: Doc, required: string[] = []): Doc {
  let { query } = body;
  if (typeof query === "string") {
    try {
      query = JSON.parse(query);
    } catch (_e) {
      throw ZenithErrors.validationFailed("query: a JSON object.");
    }
  }
  const f = pickFields({ ...body, ...(query !== undefined ? { query } : {}) }, {
    name: { type: "string", max: 200 },
    query: { type: "json" },
  }, required);
  if (f.query !== undefined) {
    if (!f.query || typeof f.query !== "object" || Array.isArray(f.query)) {
      throw ZenithErrors.validationFailed("query: a JSON object.");
    }
    f.query = JSON.stringify(f.query);
  }
  return f;
}

/** An audience as the routes answer it. */
function view(a: Doc): Doc {
  let query = {};
  try {
    query = JSON.parse(a.query);
  } catch (_e) { /* written by hand through /classes: shown as empty */ }
  return {
    objectId: a.objectId,
    name: a.name,
    query,
    timesUsed: a.timesUsed ?? 0,
    ...(a.lastUsed
      ? { lastUsed: { __type: "Date", iso: new Date(a.lastUsed).toISOString() } }
      : {}),
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

/** The query of an audience. Throws a 404 when it does not exist. */
export async function audienceQuery(db: any, objectId: string): Promise<Doc> {
  const a = await db.read(AUDIENCE_CLASS, objectId);
  if (!a) throw ZenithErrors.notFound(AUDIENCE_CLASS, objectId);
  return view(a).query;
}

/** Counts a use of an audience, as Parse does on each push that names it. */
export const audienceUsed = (db: any, objectId: string): Promise<unknown> =>
  db.update(AUDIENCE_CLASS, { objectId }, {
    lastUsed: new Date().toISOString(),
    timesUsed: { __op: "Increment", amount: 1 },
  });

/** The five routes. `check` throws when a query is not one the database takes. */
export function audienceRoutes(db: any, check: (query: Doc) => Promise<unknown>) {
  const find = async (objectId: string): Promise<Doc> => {
    const a = await db.read(AUDIENCE_CLASS, objectId);
    if (!a) throw ZenithErrors.notFound(AUDIENCE_CLASS, objectId);
    return a;
  };
  const route = (
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    summary: string,
    description: string,
    handler: (req: Request, objectId: string) => Promise<Response>,
  ) => ({
    method,
    path,
    access: "master" as const,
    readOnly: method === "GET",
    _openapi: { summary, description, tags: ["Push"] },
    handler: async (req: Request, ctx: any) => {
      try {
        return await handler(req, ctx?.params?.objectId ?? "");
      } catch (e) {
        return errRes(e);
      }
    },
  });
  const routes = [
    route(
      "GET",
      "/push_audiences",
      "Lista las audiencias guardadas",
      "Como en Parse: { results: [{ objectId, name, query, timesUsed, lastUsed? }] }, por nombre. Con limit, skip y count=1.",
      async (req) => {
        const page = parsePage(queryParams(new URL(req.url)));
        const { results, total } = await findPage(db, AUDIENCE_CLASS, {}, "name", page);
        return jsonRes({ results: results.map(view), ...(page.count ? { count: total } : {}) });
      },
    ),
    route(
      "POST",
      "/push_audiences",
      "Guarda una audiencia",
      "Cuerpo: { name, query }, con query como objeto o como texto JSON: una consulta sobre _Installation. Responde { objectId, createdAt }.",
      async (req) => {
        const f = fieldsOf(await jsonObject(req), ["name", "query"]);
        await check(JSON.parse(f.query));
        const a = await db.create(AUDIENCE_CLASS, { ...f, timesUsed: 0 });
        return jsonRes({ objectId: a.objectId, createdAt: a.createdAt }, 201);
      },
    ),
    route(
      "GET",
      "/push_audiences/:objectId",
      "Lee una audiencia",
      "Con su query como objeto.",
      async (_req, id) => jsonRes(view(await find(id))),
    ),
    route(
      "PUT",
      "/push_audiences/:objectId",
      "Cambia una audiencia",
      "name y query, los que lleguen. Responde { updatedAt }.",
      async (req, id) => {
        const f = fieldsOf(await jsonObject(req));
        if (f.query) await check(JSON.parse(f.query));
        await find(id);
        const updatedAt = new Date().toISOString();
        await db.update(AUDIENCE_CLASS, { objectId: id }, { ...f, updatedAt });
        return jsonRes({ updatedAt });
      },
    ),
    route(
      "DELETE",
      "/push_audiences/:objectId",
      "Borra una audiencia",
      "Los envíos programados que la usan ya tienen su consulta.",
      async (_req, id) => {
        await find(id);
        await db.delete(AUDIENCE_CLASS, { objectId: id });
        return jsonRes({});
      },
    ),
  ];

  const query = free("Una consulta sobre _Installation, o su texto JSON");
  describeBodies(routes, {
    "POST /push_audiences": object({ name: "string!", query }, { required: ["query"] }),
    "PUT /push_audiences/:objectId": object({ name: "string", query }),
  });

  const audience = object({
    objectId: "string!",
    name: "string!",
    query,
    timesUsed: "integer",
    lastUsed: object({ __type: "string!", iso: "date!" }),
    createdAt: "date",
    updatedAt: "date",
  });
  describeAnswers(routes, {
    "GET /push_audiences": object({ results: listOf(audience), count: "integer Con count=1" }),
    "POST /push_audiences": { 201: object({ objectId: "string!", createdAt: "date!" }) },
    "GET /push_audiences/:objectId": audience,
    "PUT /push_audiences/:objectId": object({ updatedAt: "date!" }),
    "DELETE /push_audiences/:objectId": empty,
  });
  return routes;
}
