/**
 * Favorites & Tags Trait — Favoritos + Etiquetas transversales.
 *
 * Favorites: cualquier usuario puede marcar cualquier record como favorito.
 * Tags: etiquetas de colores, aplicables a cualquier record vía TagAssignment (mismo patrón Target polimórfico
 *       que Collaboration).
 *
 * Who may do what with tags (routes open to signed-in users, `access: "user"`; API keys are not accepted):
 * - A tag has a `scope`. `personal`: its `owner` (the session user that created it) reads, manages and assigns it.
 *   `workspace`: the active members of its `workspaceId` read and assign it, and its admins create, edit and delete
 *   it. `global` (and any tag without `scope`, from before): the master key's only.
 * - A tag the caller cannot read is a 404, as is a record it cannot read through `/classes` (canReadRecord):
 *   assigning, unassigning and listing tags only touch records the caller can read, and the records of a tag are
 *   filtered the same way.
 * - Writes are allowlisted (pickFields): the server sets `scope`, `owner` and `createdBy`.
 * - The master key does everything; without `workspaceId` it creates `global` tags.
 */
import {
  describeAnswers,
  describeBodies,
  object,
  results,
  ruled,
  stored,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import { type FieldRules, pickFields } from "../../core/fields.ts";
import { canReadRecord, recordRef } from "../rest/record-access.ts";
import { tagScopeMigration } from "./favtags-migrations.ts";
import {
  createOnce,
  defineTraitClasses,
  errRes,
  jsonRes,
  now,
  pathParams,
  ptr,
  sortResults,
} from "../../core/trait-utils.ts";

const CLASS_NAME = /^_?[A-Za-z][A-Za-z0-9_]{0,63}$/;
const OBJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;

const FAVTAGS_SCHEMAS = {
  Favorite: {
    user: { type: "Pointer", targetClass: "_User", required: true },
    targetClassName: { type: "String", required: true },
    targetId: { type: "String", required: true },
    position: { type: "Number", defaultValue: 0 }, // Para reordenar favoritos
  },
  Tag: {
    name: { type: "String", required: true },
    color: { type: "String", defaultValue: "#6366f1" }, // Hex color
    icon: { type: "String" },
    description: { type: "String" },
    scope: { type: "String" }, // personal|workspace|global (none: global, from before the migration)
    owner: { type: "Pointer", targetClass: "_User" }, // personal tags
    workspaceId: { type: "String" }, // workspace tags
    createdBy: { type: "Pointer", targetClass: "_User" },
    legacyScope: { type: "Boolean" }, // set by favtags_001_tag_scope
  },
  TagAssignment: {
    tag: { type: "Pointer", targetClass: "Tag", required: true },
    targetClassName: { type: "String", required: true },
    targetId: { type: "String", required: true },
    assignedBy: { type: "Pointer", targetClass: "_User" },
  },
} as const;

const TAG_FIELDS: FieldRules = {
  name: { type: "string", max: 64 },
  color: { type: "string", max: 32 },
  icon: { type: "string", max: 64 },
  description: { type: "string", max: 500 },
};
const NEW_TAG_FIELDS: FieldRules = { ...TAG_FIELDS, workspaceId: { type: "string", max: 64 } };
const COLOR = /^#[0-9A-Fa-f]{3,8}$/;
/** Assignments of one tag checked per request (each one reads its record). */
export const MAX_TAG_RECORDS = 1000;

export type TagScope = "personal" | "workspace" | "global";
/** A tag without `scope` predates the model: global, the master key's. */
export const scopeOf = (tag: any): TagScope =>
  tag?.scope === "personal" || tag?.scope === "workspace" ? tag.scope : "global";

/**
 * Favorites and tags trait: per-user favorites on any record and personal, workspace or global
 * colored tags assignable to the records the caller can read, under `/zen/favorites` and `/zen/tags`.
 *
 * @barrits-trait ZenithFavoritesTags
 * @barrits-summary ZenithFavoritesTags
 * @barrits-provides favtags_routes, favorites, tags
 * @barrits-consumes db
 * @barrits-tags uses:schema, uses:migrations
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const FavoritesTagsTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithFavoritesTags",
  provides: ["favtags_routes", "favorites", "tags"],
  consumes: ["db"],
  tags: ["uses:schema", "uses:migrations"],
  state: [],
  runtimes: ["deno"],
  summary:
    "Favorites (any record, per-user, reorderable) and Tags (personal, workspace or global; assignable via TagAssignment to the records the caller can read).",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const schema = deps.traits["schema"];

    // The classes this trait keeps its data in: in /schemas, closed through /classes.
    defineTraitClasses(deps, "ZenithFavoritesTags", FAVTAGS_SCHEMAS, {
      Favorite: ["user.objectId,position"],
      Tag: ["workspaceId", "owner.objectId"],
      TagAssignment: ["tag.objectId", "targetId,targetClassName"],
    });
    // Tags had no owner: the migration marks the old ones `global` (master key only).
    deps.traits["migrations"]?.register?.(tagScopeMigration);

    // ── Favorites ─────────────────────────────────────────────────────────────

    const favApi = {
      async list(userId: string) {
        const results = await db.find("Favorite", { "user.objectId": userId });
        return { results: sortResults(results, "position") };
      },

      async toggle(
        userId: string,
        targetClassName: string,
        targetId: string,
      ): Promise<{ added: boolean; favorite?: any }> {
        // Plain strings only: they go into a database filter, where an object would be an operator.
        if (typeof targetClassName !== "string" || !CLASS_NAME.test(targetClassName)) {
          throw ZenithErrors.validationFailed("targetClassName must be a class name.");
        }
        if (typeof targetId !== "string" || !OBJECT_ID.test(targetId)) {
          throw ZenithErrors.validationFailed("targetId must be an objectId.");
        }
        const existing = await db.find("Favorite", {
          "user.objectId": userId,
          targetClassName,
          targetId,
        });
        if (existing.length > 0) {
          await Promise.all(
            existing.map((f: any) => db.delete("Favorite", { objectId: f.objectId })),
          );
          return { added: false };
        }
        const key = [userId, targetClassName, targetId];
        const { row: favorite } = await createOnce(db, "Favorite", key, {
          user: ptr("_User", userId),
          targetClassName,
          targetId,
          position: await db.count("Favorite", { "user.objectId": userId }),
          createdAt: now(),
          updatedAt: now(),
        });
        return { added: true, favorite };
      },

      /** Reorders the user's own favorites; ids that are not theirs are ignored (before, any favorite moved). */
      async reorder(userId: string, orderedIds: unknown) {
        if (
          !Array.isArray(orderedIds) || orderedIds.length > 1000 ||
          !orderedIds.every((id) => typeof id === "string")
        ) {
          throw ZenithErrors.validationFailed("ids must be an array of objectIds.");
        }
        const mine = new Set(
          (await db.find("Favorite", { "user.objectId": userId })).map((f: any) => f.objectId),
        );
        const own = (orderedIds as string[]).filter((id) => mine.has(id));
        await Promise.all(
          own.map((objectId, i) =>
            db.update("Favorite", { objectId }, { position: i, updatedAt: now() })
          ),
        );
        return { success: true, reordered: own.length };
      },
    };

    // ── Tags ──────────────────────────────────────────────────────────────────

    const userIdOf = (ctx: any): string | null =>
      ctx?.user?.objectId ? String(ctx.user.objectId) : null;
    const callerOf = (ctx: any) => ({
      master: ctx?.master === true,
      user: userIdOf(ctx)
        ? { objectId: userIdOf(ctx)!, roles: (ctx.user.roles ?? []).map(String) }
        : null,
    });

    /** The caller's active membership of `workspaceId`, or null. */
    const membershipOf = async (workspaceId: unknown, ctx: any) => {
      const me = userIdOf(ctx);
      if (!me || typeof workspaceId !== "string" || !workspaceId) return null;
      const [m] = await db.find("WorkspaceMember", {
        workspaceId,
        "user.objectId": me,
        status: "active",
      });
      return m ?? null;
    };

    /** What the caller may do with `tag`: read (and assign), manage (edit, delete). */
    const tagRights = async (tag: any, ctx: any) => {
      if (ctx?.master) return { read: true, manage: true };
      const me = userIdOf(ctx);
      if (!tag || !me) return { read: false, manage: false };
      switch (scopeOf(tag)) {
        case "personal": {
          const own = tag.owner?.objectId === me;
          return { read: own, manage: own };
        }
        case "workspace": {
          const m = await membershipOf(tag.workspaceId, ctx);
          return { read: !!m, manage: m?.role === "admin" };
        }
        default:
          return { read: false, manage: false };
      }
    };

    /** The tag if the caller may read it (or manage it, with `manage`); otherwise 404 (403 if it reads but not manages). */
    const tagFor = async (tagId: unknown, ctx: any, manage = false) => {
      if (typeof tagId !== "string" || !OBJECT_ID.test(tagId)) {
        throw ZenithErrors.notFound("Tag", String(tagId));
      }
      const tag = await db.read("Tag", tagId);
      const rights = await tagRights(tag, ctx);
      if (!rights.read) throw ZenithErrors.notFound("Tag", tagId);
      if (manage && !rights.manage) {
        throw ZenithErrors.forbidden("Only the tag's owner or a workspace admin may change it.");
      }
      return tag;
    };

    /** The record if the caller can read it through /classes; otherwise 404, whether it exists or not. */
    const recordFor = async (targetClassName: unknown, targetId: unknown, ctx: any) => {
      const ref = recordRef(targetClassName, targetId);
      if (!(await canReadRecord({ db, schema }, ref.className, ref.objectId, callerOf(ctx)))) {
        throw ZenithErrors.notFound(ref.className, ref.objectId);
      }
      return ref;
    };

    const checkColor = (fields: Record<string, any>) => {
      if (fields.color !== undefined && !COLOR.test(fields.color)) {
        throw ZenithErrors.validationFailed("color must be a hex color (#rgb or #rrggbb).");
      }
    };

    const tagApi = {
      /**
       * The tags the caller may read. With `workspaceId`: that workspace's (the caller must be an active member,
       * else 404). Without: the caller's personal tags and those of every workspace it is an active member of.
       * The master key gets every tag (or a workspace's).
       */
      async list(workspaceId?: string, ctx: any = { master: true }) {
        if (workspaceId !== undefined && (typeof workspaceId !== "string" || !workspaceId)) {
          throw ZenithErrors.validationFailed("workspaceId must be a string.");
        }
        if (ctx?.master) {
          const results = await db.find("Tag", workspaceId ? { workspaceId } : {});
          return { results: sortResults(results, "name") };
        }
        const me = userIdOf(ctx);
        if (!me) throw ZenithErrors.unauthorized();
        let results: any[];
        if (workspaceId) {
          if (!(await membershipOf(workspaceId, ctx))) {
            throw ZenithErrors.notFound("Workspace", workspaceId);
          }
          results = await db.find("Tag", { workspaceId, scope: "workspace" });
        } else {
          const mine = await db.find("Tag", { "owner.objectId": me, scope: "personal" });
          const workspaces: string[] = (await db.find("WorkspaceMember", {
            "user.objectId": me,
            status: "active",
          })).map((m: any) => m.workspaceId).filter((w: unknown) => typeof w === "string");
          const shared = workspaces.length
            ? await db.find("Tag", {
              workspaceId: { $in: [...new Set(workspaces)] },
              scope: "workspace",
            })
            : [];
          results = [...mine, ...shared];
        }
        return { results: sortResults(results, "name") };
      },

      /** A personal tag (owner: the caller), a workspace tag (`workspaceId`, admins), or a global one (master). */
      async create(data: Record<string, any>, ctx: any) {
        const fields = pickFields(data, NEW_TAG_FIELDS, ["name"]);
        checkColor(fields);
        const me = userIdOf(ctx);
        if (!ctx?.master && !me) throw ZenithErrors.unauthorized();
        let placement: Record<string, any>;
        if (fields.workspaceId) {
          if (!ctx?.master) {
            const m = await membershipOf(fields.workspaceId, ctx);
            if (!m) throw ZenithErrors.notFound("Workspace", fields.workspaceId);
            if (m.role !== "admin") {
              throw ZenithErrors.forbidden("Only a workspace admin may create its tags.");
            }
          }
          placement = { scope: "workspace", workspaceId: fields.workspaceId };
        } else if (ctx?.master) {
          placement = { scope: "global" };
        } else {
          placement = { scope: "personal", owner: ptr("_User", me!) };
        }
        return db.create("Tag", {
          color: "#6366f1",
          ...fields,
          ...placement,
          createdBy: me ? ptr("_User", me) : null,
          createdAt: now(),
          updatedAt: now(),
        });
      },

      async update(objectId: string, data: Record<string, any>, ctx: any = { master: true }) {
        const patch = pickFields(data, TAG_FIELDS);
        checkColor(patch);
        await tagFor(objectId, ctx, true);
        return db.update("Tag", { objectId }, { ...patch, updatedAt: now() });
      },

      /** Deletes the tag and its assignments. */
      async delete(objectId: string, ctx: any = { master: true }) {
        await tagFor(objectId, ctx, true);
        const assignments = await db.find("TagAssignment", { "tag.objectId": objectId });
        await Promise.all(
          assignments.map((a: any) => db.delete("TagAssignment", { objectId: a.objectId })),
        );
        await db.delete("Tag", { objectId });
        return { success: true, removedAssignments: assignments.length };
      },

      // ── Tag Assignments ────────────────────────────────────────────────────

      /** Assigns a tag the caller may read to a record it can read (idempotent). */
      async assign(tagId: string, targetClassName: unknown, targetId: unknown, ctx: any) {
        await tagFor(tagId, ctx);
        const ref = await recordFor(targetClassName, targetId, ctx);
        const existing = await db.find("TagAssignment", {
          "tag.objectId": tagId,
          targetClassName: ref.className,
          targetId: ref.objectId,
        });
        if (existing.length > 0) return existing[0];
        const key = [tagId, ref.className, ref.objectId];
        const { row } = await createOnce(db, "TagAssignment", key, {
          tag: ptr("Tag", tagId),
          targetClassName: ref.className,
          targetId: ref.objectId,
          assignedBy: userIdOf(ctx) ? ptr("_User", userIdOf(ctx)!) : null,
          createdAt: now(),
        });
        return row;
      },

      async unassign(
        tagId: string,
        targetClassName: unknown,
        targetId: unknown,
        ctx: any = { master: true },
      ) {
        await tagFor(tagId, ctx);
        const ref = await recordFor(targetClassName, targetId, ctx);
        const existing = await db.find("TagAssignment", {
          "tag.objectId": tagId,
          targetClassName: ref.className,
          targetId: ref.objectId,
        });
        await Promise.all(
          existing.map((a: any) => db.delete("TagAssignment", { objectId: a.objectId })),
        );
        return { success: true };
      },

      /** The tags on a record the caller can read, among those it may read. */
      async getForRecord(targetClassName: unknown, targetId: unknown, ctx: any = { master: true }) {
        const ref = await recordFor(targetClassName, targetId, ctx);
        const assignments = await db.find("TagAssignment", {
          targetClassName: ref.className,
          targetId: ref.objectId,
        });
        const ids = [...new Set(assignments.map((a: any) => a.tag?.objectId).filter(Boolean))];
        if (!ids.length) return { results: [] };
        const tags = new Map(
          (await db.find("Tag", { objectId: { $in: ids } })).map((t: any) => [t.objectId, t]),
        );
        const results = [];
        for (const id of ids) {
          const tag = tags.get(id);
          if (tag && (await tagRights(tag, ctx)).read) results.push(tag);
        }
        return { results };
      },

      /** The assignments of a tag the caller may read, to records it can read (the first MAX_TAG_RECORDS). */
      async getByTag(tagId: string, ctx: any = { master: true }) {
        await tagFor(tagId, ctx);
        const assignments = await db.find("TagAssignment", { "tag.objectId": tagId }, {
          limit: MAX_TAG_RECORDS,
        });
        if (ctx?.master) return { results: assignments };
        const caller = callerOf(ctx);
        const results: any[] = [];
        for (let i = 0; i < assignments.length; i += 25) {
          const some = assignments.slice(i, i + 25);
          const read = await Promise.all(
            some.map((a: any) =>
              canReadRecord({ db, schema }, a.targetClassName, a.targetId, caller)
            ),
          );
          results.push(...some.filter((_: any, j: number) => read[j]));
        }
        return { results };
      },
    };

    const tagRoute = (
      method: "GET" | "POST" | "PUT" | "DELETE",
      path: string,
      summary: string,
      run: (req: Request, ctx: any, p: Record<string, string>) => Promise<Response>,
    ) => ({
      access: "user" as const,
      method,
      path,
      // Read-only master access reads these classes through /classes, which checks them.
      readOnly: false,
      _openapi: { summary, tags: ["Tags"] },
      handler: async (req: Request, ctx: any) => {
        try {
          return await run(req, ctx, pathParams(path, req.url) ?? {});
        } catch (e) {
          return errRes(e);
        }
      },
    });

    const favtags_routes = [
      // Favorites: each user its own (access user).
      {
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/favorites",
        readOnly: false,
        _openapi: { summary: "Lista los favoritos del usuario", tags: ["Favorites"] },
        handler: async (_req: Request, ctx: any) => {
          try {
            if (!ctx.user) return errRes(ZenithErrors.unauthorized());
            return jsonRes(await favApi.list(ctx.user.objectId));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "POST" as const,
        path: "/zen/favorites/toggle",
        _openapi: {
          summary: "Añade o quita un favorito",
          description: "Alterna de forma idempotente.",
          tags: ["Favorites"],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            if (!ctx.user) return errRes(ZenithErrors.unauthorized());
            const b = await req.json();
            return jsonRes(await favApi.toggle(ctx.user.objectId, b.targetClassName, b.targetId));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "PUT" as const,
        path: "/zen/favorites/reorder",
        _openapi: { summary: "Reordena los favoritos", tags: ["Favorites"] },
        handler: async (req: Request, ctx: any) => {
          try {
            if (!ctx.user) return errRes(ZenithErrors.unauthorized());
            const b = await req.json();
            return jsonRes(await favApi.reorder(ctx.user.objectId, b.ids));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      // Tags: personal, workspace or global; each handler checks the tag and the record (see the module comment).
      tagRoute(
        "GET",
        "/zen/tags",
        "Lista las etiquetas que quien llama puede leer",
        async (req, ctx) => {
          const q = new URL(req.url).searchParams;
          return jsonRes(await tagApi.list(q.get("workspaceId") ?? undefined, ctx));
        },
      ),
      tagRoute(
        "POST",
        "/zen/tags",
        "Crea una etiqueta. Personal, o de un workspace si quien la crea es su administrador",
        async (req, ctx) => jsonRes(await tagApi.create(await req.json(), ctx), 201),
      ),
      tagRoute(
        "PUT",
        "/zen/tags/:objectId",
        "Actualiza una etiqueta. Su dueño o el administrador del workspace",
        async (req, ctx, p) => jsonRes(await tagApi.update(p.objectId, await req.json(), ctx)),
      ),
      tagRoute(
        "DELETE",
        "/zen/tags/:objectId",
        "Borra una etiqueta y sus asignaciones. Su dueño o el administrador del workspace",
        async (_req, ctx, p) => jsonRes(await tagApi.delete(p.objectId, ctx)),
      ),
      tagRoute(
        "POST",
        "/zen/tags/:tagId/assign",
        "Asigna una etiqueta a un registro. Un registro que quien llama puede leer",
        async (req, ctx, p) => {
          const b = await req.json();
          return jsonRes(await tagApi.assign(p.tagId, b?.targetClassName, b?.targetId, ctx), 201);
        },
      ),
      tagRoute(
        "POST",
        "/zen/tags/:tagId/unassign",
        "Quita una etiqueta de un registro. Un registro que quien llama puede leer",
        async (req, ctx, p) => {
          const b = await req.json();
          return jsonRes(await tagApi.unassign(p.tagId, b?.targetClassName, b?.targetId, ctx));
        },
      ),
      tagRoute(
        "GET",
        "/zen/tags/record/:targetClassName/:targetId",
        "Etiquetas de un registro. Las que quien llama puede leer, en un registro que puede leer",
        async (_req, ctx, p) =>
          jsonRes(await tagApi.getForRecord(p.targetClassName, p.targetId, ctx)),
      ),
      tagRoute(
        "GET",
        "/zen/tags/:tagId/records",
        "Registros con una etiqueta. Los que quien llama puede leer",
        async (_req, ctx, p) => jsonRes(await tagApi.getByTag(p.tagId, ctx)),
      ),
    ];

    const target = object({ targetClassName: "string!", targetId: "string!" });
    describeBodies(favtags_routes, {
      "POST /zen/favorites/toggle": target,
      "PUT /zen/favorites/reorder": object({
        ids: "string[]! Los objectId de los favoritos, en su orden nuevo",
      }),
      "POST /zen/tags": ruled(NEW_TAG_FIELDS, ["name"]),
      "PUT /zen/tags/:objectId": ruled(TAG_FIELDS),
      "POST /zen/tags/:tagId/assign": target,
      "POST /zen/tags/:tagId/unassign": target,
    });

    const favorite = stored(FAVTAGS_SCHEMAS.Favorite);
    const tag = stored(FAVTAGS_SCHEMAS.Tag);
    const assignment = stored(FAVTAGS_SCHEMAS.TagAssignment);
    describeAnswers(favtags_routes, {
      "GET /zen/favorites": results(favorite),
      "POST /zen/favorites/toggle": object({ added: "boolean!", favorite }),
      "PUT /zen/favorites/reorder": object({ success: "boolean!", reordered: "integer!" }),
      "GET /zen/tags": results(tag),
      "POST /zen/tags": { 201: tag },
      "PUT /zen/tags/:objectId": tag,
      "DELETE /zen/tags/:objectId": object({ success: "boolean!", removedAssignments: "integer!" }),
      "POST /zen/tags/:tagId/assign": { 201: assignment },
      "POST /zen/tags/:tagId/unassign": object({ success: "boolean!" }),
      "GET /zen/tags/record/:targetClassName/:targetId": results(tag),
      "GET /zen/tags/:tagId/records": results(assignment),
    });

    return { favtags_routes, favorites: favApi, tags: tagApi };
  },
});
