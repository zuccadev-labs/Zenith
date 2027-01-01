/**
 * Timeline Trait — Feed de actividad unificado por record.
 *
 * Agrega en orden cronológico: Notes, Tasks, Comments, Attachments,
 * Activities (ScyllaDB), y eventos de sistema (cambios de stage, etc.)
 * en un único endpoint por record. Patrón usado por Twenty y HubSpot.
 *
 * Open to signed-in users (`access: "user"`) with the rule of the collaboration trait: the timeline of a record
 * is readable only by who may read the record through `/classes` (CLP `get` and read ACL); otherwise it is a
 * 404. Notes, tasks, comments and attachments on the record follow it. An Activity carries its own data (who
 * did what), so a user sees one only if it has an ACL that lets that user read it; one without an ACL is the
 * master key's.
 */
import { describeAnswers, oneOf, results, stored } from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import { errRes, jsonRes, pathParams } from "../../core/trait-utils.ts";
import { withReadAcl } from "../rest/crud.guard.ts";
import { callerOf } from "../rest/crud.trait.ts";
import { canReadRecord, recordRef } from "../rest/record-access.ts";

/** Mapa de tipo → ícono sugerido para el frontend */
const TIMELINE_ICON: Record<string, string> = {
  Note: "file-text",
  Task: "check-square",
  Comment: "message-circle",
  Attachment: "paperclip",
  Activity: "activity",
  System: "info",
};

/**
 * Timeline trait: the chronological activity feed of one record (notes, tasks, comments,
 * attachments, activities and system events) at `/zen/timeline/:className/:objectId`.
 *
 * @barrits-trait ZenithTimeline
 * @barrits-summary ZenithTimeline
 * @barrits-provides timeline_routes, timeline
 * @barrits-consumes db, schema
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const TimelineTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithTimeline",
  provides: ["timeline_routes", "timeline"],
  consumes: ["db", "schema"],
  state: [],
  runtimes: ["deno"],

  summary:
    "Unified chronological activity feed per record: Notes, Tasks, Comments, Attachments, Activities, System events.",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const schema = deps.traits["schema"];

    const api = {
      /**
       * Recupera el timeline completo de un record.
       * Todos los items tienen: { _timelineType, _icon, createdAt, objectId, ... }
       */
      async getTimeline(
        className: string,
        objectId: string,
        opts: { limit: number; skip: number },
        ctx: any = { master: true },
      ) {
        const caller = callerOf(ctx);
        if (!caller.master && !caller.user) throw ZenithErrors.unauthorized();
        recordRef(className, objectId);
        if (!(await canReadRecord({ db, schema }, className, objectId, caller))) {
          throw ZenithErrors.notFound(className, objectId);
        }
        const where = { targetClassName: className, targetId: objectId };

        const onRecord = { recordClassName: className, recordId: objectId };
        // Each source with its own filter. An activity without an ACL is the master key's.
        const sources: Array<[type: string, where: Record<string, any>]> = [
          ["Note", where],
          ["Task", where],
          ["Comment", where],
          ["Attachment", where],
          [
            "Activity",
            caller.master ? onRecord : withReadAcl({ ...onRecord, ACL: { $exists: true } }, caller),
          ],
        ];
        // The newest `skip + limit` of each hold the page, whatever mix it is.
        const upTo = opts.skip + opts.limit;
        const parts = await Promise.all(sources.map(async ([type, where]) => {
          try {
            const [items, count] = await Promise.all([
              upTo > 0 ? db.find(type, where, { order: "-createdAt,objectId", limit: upTo }) : [],
              db.count(type, where),
            ]);
            // Normalizar: añadir _timelineType + _icon a cada item
            const tagged = items.map((item: any) => ({
              ...item,
              _timelineType: type,
              _icon: TIMELINE_ICON[type] ?? "circle",
            }));
            return { items: tagged, count };
          } catch {
            return { items: [], count: 0 };
          }
        }));
        const all = parts.flatMap((p) => p.items);

        // Ordenar por createdAt descendente (más reciente primero)
        all.sort((a, b) => {
          const ta = new Date(a.createdAt ?? 0).getTime();
          const tb = new Date(b.createdAt ?? 0).getTime();
          return tb - ta;
        });

        const total = parts.reduce((n, p) => n + p.count, 0);
        return { results: all.slice(opts.skip, upTo), total, hasMore: upTo < total };
      },
    };

    const timeline_routes = [
      {
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/timeline/:className/:objectId",
        readOnly: false,
        _openapi: {
          summary: "Línea de tiempo de un registro",
          description: "Notas, tareas, comentarios, adjuntos y actividades juntos.",
          tags: ["Timeline"],
          parameters: [
            { name: "limit", in: "query", schema: { type: "integer", default: 20 } },
            { name: "skip", in: "query", schema: { type: "integer", default: 0 } },
          ],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/timeline/:className/:objectId", req.url)!;
            const url = new URL(req.url);
            const limit = Number(url.searchParams.get("limit") ?? "20");
            const skip = Number(url.searchParams.get("skip") ?? "0");
            if (!Number.isInteger(limit) || limit < 0 || !Number.isInteger(skip) || skip < 0) {
              throw ZenithErrors.validationFailed("limit and skip must be non-negative integers.");
            }
            const opts = { limit: Math.min(limit, 100), skip };
            return jsonRes(await api.getTimeline(p.className, p.objectId, opts, ctx));
          } catch (e) {
            return errRes(e);
          }
        },
      },
    ];

    describeAnswers(timeline_routes, {
      "GET /zen/timeline/:className/:objectId": results(
        stored({}, {
          _timelineType: oneOf(["Note", "Task", "Comment", "Attachment", "Activity"]),
          _icon: "string!",
        }),
        { total: "integer!", hasMore: "boolean!" },
      ),
    });

    return { timeline_routes, timeline: api };
  },
});
