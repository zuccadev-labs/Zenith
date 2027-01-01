// deno-lint-ignore-file no-unused-vars
/**
 * GDPR/LGPD-compliant user segmentation: dynamic segments based on rules, consent-aware exports, data subject access request (DSAR) fulfillment, right-to-be-forgotten.
 */
import { describeAnswers, listOf, mapOf, object } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { scan } from "../../core/outbox.ts";
import { NO_CONTENT, pathParams } from "../../core/trait-utils.ts";
import {
  finderOfDb,
  roleCacheGeneration,
  roleResolverFor,
  usersWithRoles,
} from "../../security/roles.ts";

/** One rule of a segment: a `_User` field compared with a value, or `{field: "$role", op: "has", value}`. */
export interface SegmentRule {
  field: string;
  op: string;
  // deno-lint-ignore no-explicit-any
  value: any;
}

/** A segment's evaluation, kept for its `refreshInterval` while no `_Role` write happens in this process. */
interface CachedSegment {
  count: number;
  computedAt: number;
  ttlMs: number;
  gen: number;
  userIds: string[];
}

/** The pseudo-field of a rule on the user's roles (inherited ones included). */
export const ROLE_FIELD = "$role";
/** What a rule on a `_User` field can ask. `has` is for `$role` only. */
export const FIELD_OPS: readonly string[] = ["==", "!=", ">", "<", "contains"];
/** Rules one segment may have. */
export const MAX_RULES = 50;
/** Segments `segmentsOf` reads. */
export const MAX_SEGMENTS = 500;
const SEGMENT_NAME = /^[A-Za-z0-9_.:-]{1,128}$/;
const ROLE_NAME = /^[A-Za-z0-9_-]{1,128}$/;
const FIELD = /^[A-Za-z_][A-Za-z0-9_.]{0,127}$/;

const invalid = (msg: string) => new ZenithError(ZenithErrorCode.VALIDATION_ERROR, msg, 400);

/** Refuses rules a segment cannot evaluate (142), so a typo never matches everyone or no one silently. */
function checkRules(rules: unknown): asserts rules is SegmentRule[] {
  if (!Array.isArray(rules) || rules.length > MAX_RULES) {
    throw invalid(`rules: a list of at most ${MAX_RULES} rules.`);
  }
  for (const r of rules) {
    if (!r || typeof r !== "object" || typeof r.field !== "string") {
      throw invalid("rules[]: {field, op, value}.");
    }
    if (r.field === ROLE_FIELD) {
      if (r.op !== "has" || typeof r.value !== "string" || !ROLE_NAME.test(r.value)) {
        throw invalid(
          'rules[]: a $role rule is {"field": "$role", "op": "has", "value": "<role>"}.',
        );
      }
    } else if (!FIELD.test(r.field) || !FIELD_OPS.includes(r.op)) {
      throw invalid(`rules[]: field is a _User field and op one of ${FIELD_OPS.join(", ")}.`);
    }
  }
}

/** Whether `user` meets a rule on one of its fields (dotted paths reach nested objects). */
// deno-lint-ignore no-explicit-any
export function fieldRuleMatches(user: Record<string, any>, rule: SegmentRule): boolean {
  // deno-lint-ignore no-explicit-any
  const v = rule.field.split(".").reduce<any>((x, k) => (x == null ? undefined : x[k]), user);
  switch (rule.op) {
    case "==":
      return v === rule.value;
    case "!=":
      return v !== rule.value;
    case ">":
      return v > rule.value;
    case "<":
      return v < rule.value;
    case "contains":
      return Array.isArray(v) ? v.includes(rule.value) : String(v).includes(rule.value);
    default:
      return false;
  }
}

/** What an export says of a session: when and how, never what opens it (its hash, its sealed tokens). */
const sessionDatum = (s: Record<string, any>) =>
  Object.fromEntries(
    ["objectId", "user", "createdWith", "installationId", "createdAt", "updatedAt", "expiresAt"]
      .filter((k) => s[k] !== undefined).map((k) => [k, s[k]]),
  );

/**
 * @barrits-trait ZenithSegmentation
 * @barrits-summary ZenithSegmentation
 * @barrits-provides segmentation-routes, segmentation, audienceManager
 * @barrits-consumes db
 * @barrits-tags uses:events
 * @barrits-state segmentCache
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const SegmentationTrait = createTraitDescriptor({
  name: "ZenithSegmentation",
  provides: ["segmentation-routes", "segmentation", "audienceManager"],
  consumes: ["db"],
  tags: ["uses:events"],
  state: ["segmentCache"],
  runtimes: ["deno"],
  summary:
    "GDPR/LGPD-compliant user segmentation: dynamic segments based on rules, consent-aware exports, data subject access request (DSAR) fulfillment, right-to-be-forgotten.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const events = deps.traits["events"];

    /** The `db` capability as the role readers take it (security/roles.ts). */
    const roleDb = {
      find: (c: string, q: { where?: Record<string, unknown>; limit?: number }) =>
        db.find(c, q.where ?? {}, { limit: q.limit }),
    };
    const rolesOfUser = (userId: string): Promise<string[]> =>
      roleResolverFor(roleDb).rolesOf(userId);

    /** A cached evaluation is fresh within the segment's `refreshInterval` and while no `_Role` write happened. */
    const fresh = (c: CachedSegment | undefined): c is CachedSegment =>
      !!c && Date.now() - c.computedAt < c.ttlMs && c.gen === roleCacheGeneration();

    /** Whether `user` (with its role names) meets every rule of `seg`. */
    const meets = (seg: Record<string, any>, user: Record<string, any>, roles: Set<string>) =>
      (Array.isArray(seg.rules) ? seg.rules : []).every((r: SegmentRule) =>
        r.field === ROLE_FIELD ? roles.has(String(r.value)) : fieldRuleMatches(user, r)
      );
    const hasRoleRule = (seg: Record<string, any>) =>
      Array.isArray(seg.rules) && seg.rules.some((r: SegmentRule) => r.field === ROLE_FIELD);
    const segmentOf = async (name: string) => {
      const segments = await db.find("_Segment", { name });
      if (segments.length === 0) {
        throw new ZenithError(ZenithErrorCode.OBJECT_NOT_FOUND, `segment not found: ${name}`, 404);
      }
      return segments[0];
    };

    /**
     * The rows of `className` that belong to `userId` (`userId`, or a `user` pointer). The database looks for them;
     * where it cannot (an encrypted field does not take `$or`), the class is read page by page.
     */
    const rowsOfUser = async (className: string, userId: string) => {
      const mine = (r: any) => r.userId === userId || (r.user && r.user.objectId === userId);
      const read = async (where: Record<string, unknown>) => {
        const out: Record<string, any>[] = [];
        for await (const r of scan<Record<string, any>>(db, className, where, "objectId", 10_000)) {
          if (mine(r)) out.push(r);
        }
        return out;
      };
      try {
        return await read({ $or: [{ userId }, { "user.objectId": userId }] });
      } catch (e) {
        if ((e as { code?: unknown }).code !== ZenithErrorCode.INVALID_QUERY) throw e;
        return await read({});
      }
    };

    const traitApi: any = {
      segmentCache: new Map<string, CachedSegment>(),

      defineSegment: async (
        name: string,
        rules: SegmentRule[],
        options: { description?: string; refreshInterval?: number } = {},
      ) => {
        if (typeof name !== "string" || !SEGMENT_NAME.test(name)) {
          throw invalid("name: 1-128 letters, digits, _, -, . or :.");
        }
        checkRules(rules);
        const every = options.refreshInterval;
        if (every !== undefined && !(Number.isFinite(every) && every >= 0)) {
          throw invalid("refreshInterval: seconds.");
        }
        const segment = {
          name,
          rules,
          description: options.description || "",
          refreshInterval: options.refreshInterval || 3600,
          createdAt: new Date().toISOString(),
        };
        const existing = await db.find("_Segment", { name });
        if (existing.length > 0) {
          await db.update("_Segment", { objectId: existing[0].objectId }, segment);
        } else await db.create("_Segment", segment);
        traitApi.segmentCache.delete(name);
        return segment;
      },

      /** Every segment, by name (at most {@link MAX_SEGMENTS}). */
      listSegments: async (): Promise<Record<string, any>[]> => {
        const all: Record<string, any>[] = await db.find("_Segment", {}, { limit: MAX_SEGMENTS });
        return all
          .map(({ name, rules, description, refreshInterval, createdAt }) => ({
            name,
            rules,
            description,
            refreshInterval,
            createdAt,
          }))
          .sort((a, b) => String(a.name).localeCompare(String(b.name)));
      },

      /** Deletes the segment, not its users. What names it (a flag, a push) no longer reaches anyone by it. */
      deleteSegment: async (name: string): Promise<void> => {
        const seg = await segmentOf(name);
        await db.delete("_Segment", { objectId: seg.objectId });
        traitApi.segmentCache.delete(name);
      },

      /**
       * The ids of the users in segment `name`. Cached for the segment's `refreshInterval` (seconds, default 3600):
       * a hit answers the cached list (before, a hit answered `[]`). `$role` rules narrow the read to the role's
       * holders, inherited roles included; the other rules are checked on each of those users.
       */
      evaluateSegment: async (name: string): Promise<string[]> => {
        const cached = traitApi.segmentCache.get(name);
        if (fresh(cached)) return [...cached.userIds];
        const gen = roleCacheGeneration();
        const seg = await segmentOf(name);
        const rules: SegmentRule[] = Array.isArray(seg.rules) ? seg.rules : [];
        let holders: Set<string> | null = null;
        for (const r of rules.filter((r) => r.field === ROLE_FIELD)) {
          const ids = new Set(await usersWithRoles(finderOfDb(db), [String(r.value)]));
          const before: Set<string> | null = holders;
          holders = before ? new Set([...before].filter((id: string) => ids.has(id))) : ids;
        }
        const matched: string[] = [];
        if (holders === null || holders.size) {
          // Page by page: only the ids of those who match stay in memory, not every user.
          const where = holders === null ? {} : { objectId: { $in: [...holders] } };
          for await (const u of scan<Record<string, any>>(db, "_User", where, "objectId", 10_000)) {
            if (rules.every((r) => r.field === ROLE_FIELD || fieldRuleMatches(u, r))) {
              matched.push(u.objectId);
            }
          }
        }
        traitApi.segmentCache.set(name, {
          count: matched.length,
          computedAt: Date.now(),
          ttlMs: (Number(seg.refreshInterval) || 3600) * 1000,
          gen,
          userIds: matched,
        });
        return [...matched];
      },

      /**
       * Whether `userId` is in segment `name`, reading only that user (and its roles when the segment has a `$role`
       * rule): no scan of `_User`. A fresh cached evaluation answers without reading anything.
       */
      isMember: async (name: string, userId: string): Promise<boolean> => {
        if (typeof userId !== "string" || !userId) return false;
        const cached = traitApi.segmentCache.get(name);
        if (fresh(cached)) return cached.userIds.includes(userId);
        const seg = await segmentOf(name);
        const user = await db.read("_User", userId);
        if (!user) return false;
        const roles = new Set(hasRoleRule(seg) ? await rolesOfUser(userId) : []);
        return meets(seg, user, roles);
      },

      /** The names of the segments `userId` is in (at most {@link MAX_SEGMENTS} segments are read), sorted. */
      segmentsOf: async (userId: string): Promise<string[]> => {
        if (typeof userId !== "string" || !userId) return [];
        const segments: Record<string, any>[] = await db.find("_Segment", {}, {
          limit: MAX_SEGMENTS,
        });
        if (segments.length === 0) return [];
        const user = await db.read("_User", userId);
        if (!user) return [];
        const roles = new Set(segments.some(hasRoleRule) ? await rolesOfUser(userId) : []);
        return segments
          .filter((seg) => {
            const cached = traitApi.segmentCache.get(seg.name);
            return fresh(cached) ? cached.userIds.includes(userId) : meets(seg, user, roles);
          })
          .map((seg) => String(seg.name))
          .sort();
      },

      /** The ids of the users in any of `names` (push and update audiences), each at most once. */
      usersInSegments: async (names: readonly string[]): Promise<string[]> => {
        const out = new Set<string>();
        for (const name of names) {
          for (const id of await traitApi.evaluateSegment(name)) out.add(id);
        }
        return [...out].sort();
      },

      exportUserData: async (userId: string): Promise<Record<string, any>> => {
        const user = await db.read("_User", userId);
        if (!user) throw new Error("user not found");
        const { passwordHash, mfaSecret, passwordResetToken, _hashed_password, ...safeUser } = user;
        const allClasses = await db.listClasses();
        const data: Record<string, any> = {
          user: safeUser,
          relatedObjects: {} as Record<string, any[]>,
        };
        for (const className of allClasses) {
          if (className === "_User") continue;
          const userRelated = await rowsOfUser(className, userId);
          if (userRelated.length > 0) {
            (data.relatedObjects as any)[className] = className === "_Session"
              ? userRelated.map(sessionDatum)
              : userRelated;
          }
        }
        const files = await deps.traits["storage"]?.filesOfUser?.(userId) ?? [];
        if (files.length) data.relatedObjects._File = files;
        return data;
      },

      /**
       * Erases a person: the account in engine-auth with what hangs from it (sessions, keys, installations,
       * memberships), their push subscriptions, their own files, their rows and, last, their `_User`. A failure
       * throws, and repeating it finishes the work. No triggers run on the rows. `keptFiles` are the ones they
       * uploaded for a customer (`tenantId`): they are the customer's. With `compliance`, it leaves a trace.
       */
      deleteUserData: async (
        userId: string,
        by: { actor?: string; ipAddress?: string } = {},
      ): Promise<{ deletedFrom: string[]; files: number; keptFiles: number }> => {
        const deletedFrom: string[] = [];
        await deps.traits["user-manager"]?.deleteLogin?.(userId);
        const push = deps.traits["enginePush"];
        if (push?.enabled) {
          // The piece is on by itself: without the engine's socket on this machine there is nobody to ask.
          if (await Deno.stat(push.client.socket).then(() => true, () => false)) {
            await push.purgeUser(userId);
          } else {console.warn(
              "[segmentation] engine-push is not running here: its subscriptions stay.",
            );}
        }
        const storage = deps.traits["storage"];
        const files: number = await storage?.eraseUser?.(userId) ?? 0;
        if (files) deletedFrom.push("_File");
        const keptFiles: number = (await storage?.filesOfUser?.(userId) ?? []).length;
        const allClasses = await db.listClasses();
        for (const className of allClasses) {
          if (className === "_User") continue;
          const userRelated = await rowsOfUser(className, userId);
          for (const r of userRelated) {
            await db.delete(className, { objectId: r.objectId });
          }
          if (userRelated.length > 0) deletedFrom.push(className);
        }
        await db.delete("_User", { objectId: userId });
        deletedFrom.push("_User");
        traitApi.segmentCache.clear();
        // The data is gone already: a trace that cannot be written is said in the log and does not undo it.
        await deps.traits["compliance"]?.recordAudit?.({
          actor: by.actor ?? "master",
          action: "user.erased",
          resource: "_User",
          resourceId: userId,
          ...(by.ipAddress ? { ipAddress: by.ipAddress } : {}),
          metadata: { deletedFrom, files, keptFiles },
        })?.catch((e: Error) =>
          console.error(`[segmentation] an erasure left no trace in _AuditLog: ${e.message}`)
        );
        if (events) events.emit("user.gdpr.erased", { userId, deletedFrom, files, keptFiles });
        return { deletedFrom, files, keptFiles };
      },
    };

    /** The `:name` of a route, decoded: a name may have a `:`. */
    const nameIn = (pattern: string, req: Request) =>
      decodeURIComponent(pathParams(pattern, req.url)!.name);

    const segmentation_routes = [
      {
        method: "GET" as const,
        path: "/segments",
        readOnly: true,
        _openapi: { summary: "Lista los segmentos", description: "Por nombre, 500 como mucho." },
        handler: async () => Response.json({ results: await traitApi.listSegments() }),
      },
      {
        method: "DELETE" as const,
        path: "/segments/:name",
        _openapi: {
          summary: "Borra un segmento",
          description: "Borra la definición; sus usuarios no se tocan.",
          parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }],
        },
        handler: async (req: Request) => {
          await traitApi.deleteSegment(nameIn("/segments/:name", req));
          return NO_CONTENT;
        },
      },
      {
        method: "POST" as const,
        path: "/segments",
        _openapi: {
          summary: "Define o actualiza un segmento",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    name: { type: "string" },
                    rules: { type: "array" },
                    description: { type: "string" },
                    refreshInterval: {
                      type: "integer",
                      description: "Segundos que vale una evaluación (3600)",
                    },
                  },
                  required: ["name", "rules"],
                },
              },
            },
          },
        },
        handler: async (req: Request) => {
          const body = await req.json() as {
            name: string;
            rules: any[];
            description?: string;
            refreshInterval?: number;
          };
          const seg = await traitApi.defineSegment(body.name, body.rules, {
            description: body.description,
            refreshInterval: body.refreshInterval,
          });
          return new Response(JSON.stringify(seg), {
            status: 201,
            headers: { "content-type": "application/json" },
          });
        },
      },
      {
        method: "GET" as const,
        path: "/segments/:name/evaluate",
        readOnly: true,
        _openapi: {
          summary: "Evalúa un segmento",
          description: "Devuelve los ids de los usuarios que cumplen.",
          parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }],
        },
        handler: async (req: Request) => {
          const name = nameIn("/segments/:name/evaluate", req);
          const userIds = await traitApi.evaluateSegment(name);
          return new Response(JSON.stringify({ name, count: userIds.length, userIds }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
      {
        method: "GET" as const,
        path: "/gdpr/export/:userId",
        // Everything about a person: only with full master access.
        readOnly: false,
        _openapi: {
          summary: "Exporta todos los datos de un usuario (DSAR)",
          parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
        },
        handler: async (req: Request) => {
          const userId = new URL(req.url).pathname.split("/")[3];
          const data = await traitApi.exportUserData(userId);
          return new Response(JSON.stringify(data), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
      {
        method: "DELETE" as const,
        path: "/gdpr/user/:userId",
        _openapi: {
          summary: "Borra todos los datos de un usuario",
          description:
            "Derecho al olvido: su cuenta de acceso, sus archivos, sus objetos (userId o user) y su _User. Repetirla termina lo que se quedó a medias.",
          parameters: [{ name: "userId", in: "path", required: true, schema: { type: "string" } }],
        },
        handler: async (req: Request, ctx: any) => {
          const userId = new URL(req.url).pathname.split("/")[3];
          const result = await traitApi.deleteUserData(userId, {
            actor: ctx?.apiKey?.id ? `key:${ctx.apiKey.id}` : "master",
            ipAddress: typeof ctx?.clientIp === "string" ? ctx.clientIp : undefined,
          });
          return new Response(JSON.stringify(result), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
    ];

    const segment = object({
      name: "string!",
      rules: listOf(object({ field: "string!", op: "string!", value: "any" })),
      description: "string!",
      refreshInterval: "integer! Segundos que vale una evaluación",
      createdAt: "date!",
    }, { required: ["rules"] });
    describeAnswers(segmentation_routes, {
      "GET /segments": object({ results: listOf(segment) }, { required: ["results"] }),
      "POST /segments": { 201: segment },
      "DELETE /segments/:name": { 204: null },
      "GET /segments/:name/evaluate": object({
        name: "string!",
        count: "integer!",
        userIds: "string[]!",
      }),
      "GET /gdpr/export/:userId": object({
        user: "object! Su _User, sin credenciales",
        relatedObjects: mapOf(
          listOf({ type: "object" }),
          "Sus objetos, por clase",
        ),
      }, { required: ["relatedObjects"] }),
      "DELETE /gdpr/user/:userId": object({
        deletedFrom: "string[]! Las clases con algo suyo",
        files: "integer! Los archivos suyos borrados",
        keptFiles: "integer! Los que subió para un cliente: son del cliente y se quedan",
      }),
    });

    return {
      "segmentation-routes": segmentation_routes,
      "segmentation": traitApi,
      "audienceManager": traitApi,
    };
  },
});
