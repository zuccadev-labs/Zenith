/**
 * Views Trait — Persistencia de vistas (Kanban, Table, Calendar, List).
 *
 * Cada vista almacena: tipo, filtros activos, campos visibles/ocultos,
 * sorts y posición de columnas Kanban. Permite a cualquier frontend
 * reconstruir el estado exacto de una vista guardada sin lógica propia.
 */
import {
  describeAnswers,
  describeBodies,
  listOf,
  results,
  ruled,
  stored,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import { bodyObject, type FieldRules, pickFields } from "../../core/fields.ts";
import {
  defineTraitClasses,
  errRes,
  jsonRes,
  now,
  pathParams,
  ptr,
} from "../../core/trait-utils.ts";

const VIEWS_SCHEMAS = {
  ZenithView: {
    name: { type: "String", required: true },
    objectType: { type: "String", required: true }, // "Contact" | "Deal" | "Lead" | ...
    type: { type: "String", defaultValue: "table" }, // table|kanban|calendar|list|board
    icon: { type: "String" },
    isDefault: { type: "Boolean", defaultValue: false },
    isShared: { type: "Boolean", defaultValue: false },
    owner: { type: "Pointer", targetClass: "_User" },
    workspaceId: { type: "String" },
    kanbanFieldName: { type: "String" }, // Campo usado para agrupar columnas Kanban
    position: { type: "Number", defaultValue: 0 },
  },
  ZenithViewFilter: {
    view: { type: "Pointer", targetClass: "ZenithView", required: true },
    fieldName: { type: "String", required: true },
    operator: { type: "String", required: true }, // eq|neq|gt|lt|in|like|ilike|is|startsWith
    value: { type: "String" }, // Serializado como string (el cliente deserializa)
    displayValue: { type: "String" }, // Valor legible para mostrar en UI
    isActive: { type: "Boolean", defaultValue: true },
    position: { type: "Number", defaultValue: 0 },
  },
  ZenithViewSort: {
    view: { type: "Pointer", targetClass: "ZenithView", required: true },
    fieldName: { type: "String", required: true },
    direction: { type: "String", defaultValue: "asc" }, // asc|desc
    position: { type: "Number", defaultValue: 0 },
  },
  ZenithViewField: {
    view: { type: "Pointer", targetClass: "ZenithView", required: true },
    fieldName: { type: "String", required: true },
    isVisible: { type: "Boolean", defaultValue: true },
    width: { type: "Number", defaultValue: 160 }, // px para columnas tabla
    position: { type: "Number", defaultValue: 0 },
  },
} as const;

const FIELD_NAME = { type: "string", max: 128 } as const;

/** What a user may write on a view. `owner` is the server's: the session user. */
export const VIEW_RULES: FieldRules = {
  name: { type: "string", max: 200 },
  objectType: { type: "string", max: 64 },
  type: { type: "enum", values: ["table", "kanban", "calendar", "list", "board"] },
  icon: { type: "string", max: 64 },
  isDefault: { type: "boolean" },
  isShared: { type: "boolean" },
  workspaceId: { type: "string", max: 64, nullable: true },
  kanbanFieldName: { type: "string", max: 128, nullable: true },
  position: { type: "number" },
};
/** The master key may also name the owner (`ownerId`). */
const MASTER_VIEW_RULES: FieldRules = {
  ...VIEW_RULES,
  ownerId: { type: "string", max: 64, nullable: true },
};

const MAX_SUB_ITEMS = 100;
const FILTER_OPS = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "notIn",
  "like",
  "ilike",
  "is",
  "isNot",
  "startsWith",
  "endsWith",
];
/** filters, sorts and fields: the key in the body, its class, its allowlist and its required fields. */
const SUB_COLLECTIONS: [string, string, FieldRules, string[]][] = [
  ["filters", "ZenithViewFilter", {
    fieldName: FIELD_NAME,
    operator: { type: "enum", values: FILTER_OPS },
    value: { type: "string", max: 4000, nullable: true },
    displayValue: { type: "string", max: 4000, nullable: true },
    isActive: { type: "boolean" },
    position: { type: "number" },
  }, ["fieldName", "operator"]],
  ["sorts", "ZenithViewSort", {
    fieldName: FIELD_NAME,
    direction: { type: "enum", values: ["asc", "desc"] },
    position: { type: "number" },
  }, ["fieldName"]],
  ["fields", "ZenithViewField", {
    fieldName: FIELD_NAME,
    isVisible: { type: "boolean" },
    width: { type: "number", min: 0, max: 10000 },
    position: { type: "number" },
  }, ["fieldName"]],
];

/**
 * Views trait: saved views (Kanban, table, calendar, list) with their filters, visible fields,
 * sorts and column layout, under `/zen/views`, so any frontend can restore a view as saved.
 *
 * @barrits-trait ZenithViews
 * @barrits-summary ZenithViews
 * @barrits-provides views_routes, views
 * @barrits-consumes db
 * @barrits-tags uses:schema
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const ViewsTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithViews",
  provides: ["views_routes", "views"],
  consumes: ["db"],
  tags: ["uses:schema"],
  state: [],
  runtimes: ["deno"],

  summary:
    "Saved Views (Kanban/Table/Calendar/List) with persistent Filters, Sorts and Field visibility per user.",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];

    // The classes this trait keeps its data in: in /schemas, closed through /classes.
    defineTraitClasses(deps, "ZenithViews", VIEWS_SCHEMAS, {
      ZenithView: ["objectType"],
      ZenithViewField: ["view.objectId"],
      ZenithViewFilter: ["view.objectId"],
      ZenithViewSort: ["view.objectId"],
    });

    // Helper: carga una vista con sus filters, sorts y fields en una sola respuesta
    async function hydrateView(view: any) {
      const [filters, sorts, fields] = await Promise.all([
        db.find("ZenithViewFilter", { "view.objectId": view.objectId }),
        db.find("ZenithViewSort", { "view.objectId": view.objectId }),
        db.find("ZenithViewField", { "view.objectId": view.objectId }),
      ]);
      return {
        ...view,
        filters: filters.sort((a: any, b: any) => a.position - b.position),
        sorts: sorts.sort((a: any, b: any) => a.position - b.position),
        fields: fields.sort((a: any, b: any) => a.position - b.position),
      };
    }

    // ── Who may do what ───────────────────────────────────────────────────────
    // Routes are open to signed-in users (access user). A view belongs to the user who created it (`owner`, set
    // by the server). Its owner reads and changes it; a view shared to a workspace (`isShared` + `workspaceId`)
    // is read by the active members of that workspace; a shared view without a workspace (only the master key
    // makes those) is read by every user. Only the owner and the master key change or delete a view. A view the
    // caller may not read is a 404. API keys are not accepted: a key is a service, not an owner.

    /** Workspaces where `userId` is an active member. */
    const workspacesOf = async (userId: string): Promise<Set<string>> => {
      const rows = await db.find("WorkspaceMember", { "user.objectId": userId, status: "active" })
        .catch(() => []);
      return new Set(rows.map((m: any) => String(m.workspaceId)));
    };

    const isOwner = (view: any, ctx: any) =>
      !!ctx?.user?.objectId && view?.owner?.objectId === String(ctx.user.objectId);

    const readable = (view: any, ctx: any, workspaces: Set<string>) => {
      if (ctx?.master || isOwner(view, ctx)) return true;
      if (view?.isShared !== true) return false;
      if (!view.workspaceId) return true;
      return workspaces.has(String(view.workspaceId));
    };

    const requireCaller = (ctx: any) => {
      if (!ctx?.master && !ctx?.user?.objectId) throw ZenithErrors.unauthorized();
    };

    /** The view if the caller may read it (and change it, with `write`): else 404, or 403 if it reads but may not write. */
    const viewFor = async (objectId: string, ctx: any, write = false) => {
      requireCaller(ctx);
      const view = await db.read("ZenithView", objectId);
      if (!view) throw ZenithErrors.notFound("ZenithView", objectId);
      if (ctx?.master || isOwner(view, ctx)) return view;
      const ws = await workspacesOf(String(ctx.user.objectId));
      if (!readable(view, ctx, ws)) throw ZenithErrors.notFound("ZenithView", objectId);
      if (write) throw ZenithErrors.forbidden("Only the owner of a view may change it.");
      return view;
    };

    /**
     * The view fields of a client write. A user shares a view only to a workspace where it is an active
     * member; a shared view without a workspace is the master key's.
     */
    const viewFields = async (body: unknown, ctx: any, creating: boolean, current?: any) => {
      const required = creating ? ["name", "objectType"] : [];
      if (ctx?.master) {
        const data = pickFields(body, MASTER_VIEW_RULES, required);
        if (data.ownerId !== undefined) {
          data.owner = data.ownerId ? ptr("_User", data.ownerId) : null;
          delete data.ownerId;
        }
        return data;
      }
      const data = pickFields(body, VIEW_RULES, required);
      const shared = data.isShared ?? current?.isShared ?? false;
      const workspaceId = data.workspaceId !== undefined ? data.workspaceId : current?.workspaceId;
      if (shared && !workspaceId) {
        throw ZenithErrors.validationFailed("A shared view needs a workspaceId.");
      }
      if (data.workspaceId) {
        const ws = await workspacesOf(String(ctx.user.objectId));
        if (!ws.has(data.workspaceId)) throw ZenithErrors.notFound("Workspace", data.workspaceId);
      }
      return data;
    };

    /** filters/sorts/fields of a client write, each item checked against its allowlist. */
    const subItems = (body: Record<string, any>) => {
      const out: Record<string, Record<string, any>[] | undefined> = {};
      for (const [key, , rules, required] of SUB_COLLECTIONS) {
        const items = body[key];
        if (items === undefined) continue;
        if (!Array.isArray(items) || items.length > MAX_SUB_ITEMS) {
          throw ZenithErrors.validationFailed(
            `${key} must be a list of at most ${MAX_SUB_ITEMS} items.`,
          );
        }
        out[key] = items.map((item) => pickFields(item, rules, required));
      }
      return out;
    };

    /** Replaces the filters/sorts/fields of a view with `items` (the keys it has). */
    const writeSubItems = async (
      viewId: string,
      items: Record<string, Record<string, any>[] | undefined>,
      replace: boolean,
    ) => {
      await Promise.all(SUB_COLLECTIONS.map(async ([key, className]) => {
        const list = items[key];
        if (!list) return;
        if (replace) {
          const old = await db.find(className, { "view.objectId": viewId });
          await Promise.all(old.map((e: any) => db.delete(className, { objectId: e.objectId })));
        }
        await Promise.all(
          list.map((item, i) =>
            db.create(className, {
              ...item,
              view: ptr("ZenithView", viewId),
              position: item.position ?? i,
              createdAt: now(),
            })
          ),
        );
      }));
    };

    const splitBody = (body: unknown) => {
      const { filters, sorts, fields, ...rest } = bodyObject(body);
      return { rest, items: subItems({ filters, sorts, fields }) };
    };

    const api = {
      /** Views of `objectType` the caller may read (all of them for the master key): the first 1000, by position. */
      async listViews(objectType: string, ctx: any) {
        requireCaller(ctx);
        if (typeof objectType !== "string") {
          throw ZenithErrors.validationFailed("objectType must be a string.");
        }
        const where: Record<string, any> = { objectType };
        if (!ctx?.master) {
          // What `readable` says, asked of the database.
          const me = String(ctx.user.objectId);
          where.$or = [
            { "owner.objectId": me },
            { isShared: true, workspaceId: { $in: [null, "", ...await workspacesOf(me)] } },
          ];
        }
        const order = { order: "position,objectId", limit: 1000 };
        return { results: await db.find("ZenithView", where, order) };
      },

      async getView(objectId: string, ctx: any) {
        return hydrateView(await viewFor(objectId, ctx));
      },

      async createView(body: Record<string, any>, ctx: any) {
        requireCaller(ctx);
        const { rest, items } = splitBody(body);
        const data = await viewFields(rest, ctx, true);
        const owner = ctx?.master ? (data.owner ?? null) : ptr("_User", String(ctx.user.objectId));
        const view = await db.create("ZenithView", {
          isShared: false,
          ...data,
          owner,
          position: data.position ?? Date.now(),
          createdAt: now(),
          updatedAt: now(),
        });
        await writeSubItems(view.objectId, items, false);
        return hydrateView(view);
      },

      async updateView(objectId: string, body: Record<string, any>, ctx: any) {
        const existing = await viewFor(objectId, ctx, true);
        const { rest, items } = splitBody(body);
        const data = await viewFields(rest, ctx, false, existing);
        const updated = await db.update("ZenithView", { objectId }, { ...data, updatedAt: now() });
        // Sincronización de filters/sorts/fields: elimina existentes y recrea
        await writeSubItems(objectId, items, true);
        return hydrateView(updated ?? existing);
      },

      async deleteView(objectId: string, ctx: any) {
        await viewFor(objectId, ctx, true);
        // Cascade delete sub-colecciones en paralelo
        await Promise.all(
          SUB_COLLECTIONS.map(async ([, cls]) => {
            const items = await db.find(cls, { "view.objectId": objectId });
            await Promise.all(items.map((i: any) => db.delete(cls, { objectId: i.objectId })));
          }),
        );
        await db.delete("ZenithView", { objectId });
        return { success: true };
      },
    };

    const views_routes = [
      {
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/views",
        readOnly: false,
        _openapi: { summary: "Lista las vistas de un objectType", tags: ["Views"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const q = new URL(req.url).searchParams;
            return jsonRes(await api.listViews(q.get("objectType") ?? "", ctx));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/views/:objectId",
        readOnly: false,
        _openapi: { summary: "Lee una vista con sus filtros, orden y campos", tags: ["Views"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/views/:objectId", req.url)!;
            return jsonRes(await api.getView(p.objectId, ctx));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "POST" as const,
        path: "/zen/views",
        _openapi: { summary: "Crea una vista con su configuración completa", tags: ["Views"] },
        handler: async (req: Request, ctx: any) => {
          try {
            return jsonRes(await api.createView(await req.json(), ctx), 201);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "PUT" as const,
        path: "/zen/views/:objectId",
        _openapi: {
          summary: "Actualiza una vista",
          description: "Sincroniza sus filtros y su orden.",
          tags: ["Views"],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/views/:objectId", req.url)!;
            return jsonRes(await api.updateView(p.objectId, await req.json(), ctx));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "DELETE" as const,
        path: "/zen/views/:objectId",
        _openapi: { summary: "Borra una vista", description: "En cascada.", tags: ["Views"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/views/:objectId", req.url)!;
            await api.deleteView(p.objectId, ctx);
            return new Response(null, { status: 204 });
          } catch (e) {
            return errRes(e);
          }
        },
      },
    ];

    const parts = {
      ownerId: "string Solo con la master key",
      ...Object.fromEntries(
        SUB_COLLECTIONS.map(([key, , rules, required]) => [key, listOf(ruled(rules, required))]),
      ),
    };
    describeBodies(views_routes, {
      "POST /zen/views": ruled(VIEW_RULES, ["name", "objectType"], parts),
      "PUT /zen/views/:objectId": ruled(VIEW_RULES, [], parts),
    });

    const view = stored(VIEWS_SCHEMAS.ZenithView, {
      filters: listOf(stored(VIEWS_SCHEMAS.ZenithViewFilter)),
      sorts: listOf(stored(VIEWS_SCHEMAS.ZenithViewSort)),
      fields: listOf(stored(VIEWS_SCHEMAS.ZenithViewField)),
    });
    describeAnswers(views_routes, {
      "GET /zen/views": results(stored(VIEWS_SCHEMAS.ZenithView)),
      "GET /zen/views/:objectId": view,
      "POST /zen/views": { 201: view },
      "PUT /zen/views/:objectId": view,
      "DELETE /zen/views/:objectId": null,
    });

    return { views_routes, views: api };
  },
});
