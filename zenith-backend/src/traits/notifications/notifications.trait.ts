/**
 * Notifications Trait — Notificaciones in-app + push via SSE/WebSocket.
 *
 * Patrón: el servidor emite notificaciones; el frontend se suscribe via
 * Server-Sent Events (SSE) en `/zen/notifications/stream`.
 * Sin dependencia de WebSocket externo — SSE es suficiente para
 * notificaciones unidireccionales y funciona sobre HTTP/1.1 y HTTP/2.
 *
 * Con `enginePush` (engine-push de zutool, por su socket) cada notificación llega además a los
 * dispositivos, Telegram, Slack o email que el usuario tenga suscritos (titular
 * `zenith:<app>:<userId>`), sin esperar. Si engine-push no contesta, queda solo in-app, como antes.
 */
import { extractSessionToken } from "../../core/pipeline.ts";
import { sessionAuthenticator } from "../../core/ws.ts";
import {
  content,
  describeAnswers,
  describeBodies,
  object,
  results,
  stored,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import { type LiveQueryFanout, localFanout } from "../realtime/fanout.ts";
import {
  defineTraitClasses,
  errRes,
  findPage,
  jsonRes,
  now,
  parsePage,
  pathParams,
  queryParams,
} from "../../core/trait-utils.ts";

const NOTIFICATION_SCHEMA = {
  Notification: {
    userId: { type: "String", required: true }, // objectId del destinatario
    type: { type: "String", defaultValue: "info" }, // info|success|warning|error|mention|task|comment
    title: { type: "String" },
    body: { type: "String", required: true },
    link: { type: "String" }, // URL o path a navegar al hacer click
    targetClassName: { type: "String" }, // Clase del record relacionado
    targetId: { type: "String" }, // objectId del record relacionado
    source: { type: "String", defaultValue: "system" }, // system|agent|user|webhook|cloud
    tenantId: { type: "String" }, // the customer it belongs to (Zen.Notifications.send in a customer's request)
    isRead: { type: "Boolean", defaultValue: false },
    readAt: { type: "Date" },
  },
} as const;

/** What the notifications the engine writes by itself say, by language. */
const TEXTS = {
  es: {
    mentioned: "Te mencionaron",
    inAComment: "Mención en un comentario",
    taskAssigned: "Nueva tarea asignada",
  },
  en: {
    mentioned: "You were mentioned",
    inAComment: "Mention in a comment",
    taskAssigned: "New task assigned to you",
  },
} as const;
type Language = keyof typeof TEXTS;

/** `notifications` in the configuration. */
export interface NotificationsConfig {
  /**
   * The language of what the engine writes by itself (a task assigned, a mention) to a user whose language it does not
   * know or has no texts in. `es` by default.
   */
  readonly language?: Language;
}

/** `es` for `es-MX` or `es_MX`, when there are texts in it. */
const languageOf = (v: unknown): Language | undefined => {
  const short = typeof v === "string" ? v.toLowerCase().split(/[-_]/)[0] : "";
  return Object.hasOwn(TEXTS, short) ? short as Language : undefined;
};

/**
 * Open notification streams one user may hold in this process (tabs, devices). Each one is a socket and a stream
 * the server keeps until the client leaves: without a cap, one session could open them until the process ran out.
 */
export const MAX_STREAMS_PER_USER = 5;
/** Open notification streams in this process, all users together. */
export const MAX_STREAMS_TOTAL = 10_000;

let openStreams = 0;

/** How often a stream gets a comment line, so that no proxy takes it for dead. */
export const HEARTBEAT_MS = 25_000;
/** Heartbeats between two checks of the session that opened a stream: five minutes, as LiveQuery's sockets. */
export const BEATS_PER_CHECK = 12;

/**
 * Notifications trait: in-app notifications with read state under `/zen/notifications`, streamed
 * live over Server-Sent Events at `/zen/notifications/stream`, and also delivered through
 * engine-push when `enginePush` is configured.
 *
 * @barrits-trait ZenithNotifications
 * @barrits-summary ZenithNotifications
 * @barrits-provides notifications_routes, notifications
 * @barrits-consumes db
 * @barrits-tags uses:events, uses:enginePush, uses:schema
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const NotificationsTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithNotifications",
  provides: ["notifications_routes", "notifications"],
  consumes: ["db"],
  tags: ["uses:events", "uses:enginePush", "uses:schema"],
  state: [],
  runtimes: ["deno"],
  summary:
    "In-app notifications with SSE push stream. Supports read/unread, batch mark-all-read, type filtering and real-time delivery.",

  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const events = deps.traits["events"];

    // The classes this trait keeps its data in: in /schemas, closed through /classes.
    defineTraitClasses(deps, "ZenithNotifications", NOTIFICATION_SCHEMA, {
      Notification: ["userId,-createdAt,objectId", "userId,isRead"],
    });

    /** The open streams of this engine, by user. */
    const clients = new Map<string, ReadableStreamDefaultController<string>[]>();
    /** Emite un evento SSE a todos los canales del usuario */
    const pushSSE = (userId: string, payload: unknown): void => {
      const data = `data: ${JSON.stringify(payload)}\n\n`;
      for (const ctrl of clients.get(userId) ?? []) {
        try {
          ctrl.enqueue(data);
        } catch { /* canal cerrado */ }
      }
    };
    /** Carries what is created here to the replicas where the user is connected (realtime/fanout.ts). */
    let fanout: LiveQueryFanout = localFanout();

    let language: Language = "es";
    /**
     * The texts for a user: in the `locale` of their profile, if the app keeps one; else in the one of the device of
     * theirs used last (`localeIdentifier`, which Parse's SDKs send); else in the project's.
     */
    const textsFor = async (userId: string) => {
      try {
        const own = languageOf((await db.read("_User", userId))?.locale);
        if (own) return TEXTS[own];
        const [device] = await db.find("_Installation", { "user.objectId": userId }, {
          order: "-updatedAt",
          limit: 1,
        });
        return TEXTS[languageOf(device?.localeIdentifier) ?? language];
      } catch (e) {
        // A notification in the project's language is better than none.
        console.warn(`[notifications] language of a user: ${(e as Error).message}`);
        return TEXTS[language];
      }
    };

    // Escuchar eventos del sistema y convertirlos en notificaciones
    if (events) {
      events.on?.("Notification.create", async (data: any) => {
        await api.create(data.userId, data);
      });
      // Propagar eventos de colaboración como notificaciones
      events.on?.("Comment.created", async (comment: any) => {
        for (const mention of comment.mentions ?? []) {
          if (mention.objectId) {
            const text = await textsFor(mention.objectId);
            await api.create(mention.objectId, {
              type: "mention",
              title: text.mentioned,
              body: comment.body?.slice?.(0, 120) ?? text.inAComment,
              targetClassName: comment.targetClassName,
              targetId: comment.targetId,
              source: "user",
            });
          }
        }
      });
      events.on?.("Task.created", async (task: any) => {
        if (task.assignee?.objectId) {
          await api.create(task.assignee.objectId, {
            type: "task",
            title: (await textsFor(task.assignee.objectId)).taskAssigned,
            body: task.title,
            targetClassName: "Task",
            targetId: task.objectId,
            source: "user",
          });
        }
      });
    }

    /** engine-push, sin esperar: un proveedor lento o caído nunca frena la notificación in-app. */
    const relayToDevices = (userId: string, n: any): void => {
      const enginePush = deps.traits["enginePush"];
      if (!enginePush?.enabled || !n) return;
      const message = enginePush.message({
        title: n.title,
        body: n.body,
        kind: `zenith-${n.type ?? "info"}`,
        urgency: n.type === "error" || n.type === "mention" ? "high" : "normal",
        data: {
          notificationId: n.objectId,
          link: n.link,
          targetClassName: n.targetClassName,
          targetId: n.targetId,
        },
      });
      api.relayed = enginePush.sendToUser(userId, message).catch(() => null);
    };

    const api = {
      configure(config: NotificationsConfig): void {
        const wanted = config.language ?? "es";
        if (!Object.hasOwn(TEXTS, wanted)) {
          throw new Error(`notifications.language: ${Object.keys(TEXTS).join(" or ")}.`);
        }
        language = wanted;
      },

      /**
       * Shares the notifications with the other replicas. Only ids travel: a replica with a stream of that user reads
       * the notification from the database.
       */
      async useFanout(next: LiveQueryFanout): Promise<void> {
        await fanout.stop();
        fanout = next;
        await fanout.start(async ({ object: { objectId, userId } }) => {
          if (!clients.has(String(userId))) return;
          const notification = await db.read("Notification", String(objectId));
          if (notification) {
            pushSSE(notification.userId, { event: "notification", data: notification });
          }
        });
      },
      closeConnections: () => fanout.stop(),

      /** El último reenvío a engine-push (para pruebas y diagnóstico). */
      relayed: Promise.resolve(null) as Promise<unknown>,

      async create(
        userId: string,
        data: Partial<
          {
            type: string;
            title: string;
            body: string;
            link: string;
            targetClassName: string;
            targetId: string;
            source: string;
            tenantId: string;
          }
        >,
      ) {
        if (!userId || !data.body) return null;
        const notification = await db.create("Notification", {
          userId,
          ...data,
          type: data.type ?? "info",
          source: data.source ?? "system",
          isRead: false,
          createdAt: now(),
          updatedAt: now(),
        });
        pushSSE(userId, { event: "notification", data: notification });
        fanout.publish({
          op: "create",
          className: "Notification",
          object: { objectId: notification.objectId, userId },
        }).catch((e) =>
          console.warn(`[notifications] not sent to the other replicas: ${(e as Error).message}`)
        );
        relayToDevices(userId, notification);
        return notification;
      },

      async list(userId: string, q: Record<string, any>) {
        const where: Record<string, any> = { userId };
        if (q.type) where.type = q.type;
        if (q.isRead !== undefined) where.isRead = q.isRead === "true";
        const [page, unreadCount] = await Promise.all([
          findPage(db, "Notification", where, "-createdAt", parsePage(q)),
          // Unread among the ones asked for: none when only the read ones are listed.
          where.isRead === true ? 0 : db.count("Notification", { ...where, isRead: false }),
        ]);
        return { results: page.results, unreadCount, total: page.total };
      },

      async markRead(objectId: string, userId: string, master = false) {
        const notif = await db.read("Notification", objectId);
        if (!notif) throw ZenithErrors.notFound("Notification", objectId);
        // Someone else's notification does not exist for the caller (no 403 that confirms it does).
        if (!master && notif.userId !== userId) {
          throw ZenithErrors.notFound("Notification", objectId);
        }
        return db.update("Notification", { objectId }, {
          isRead: true,
          readAt: now(),
          updatedAt: now(),
        });
      },

      async markAllRead(userId: string) {
        const unread = await db.find("Notification", { userId, isRead: false });
        await Promise.all(
          unread.map((n: any) =>
            db.update("Notification", { objectId: n.objectId }, {
              isRead: true,
              readAt: now(),
              updatedAt: now(),
            })
          ),
        );
        return { markedRead: unread.length };
      },

      async delete(objectId: string, userId: string, master = false) {
        const notif = await db.read("Notification", objectId);
        if (!notif) throw ZenithErrors.notFound("Notification", objectId);
        // Someone else's notification does not exist for the caller (no 403 that confirms it does).
        if (!master && notif.userId !== userId) {
          throw ZenithErrors.notFound("Notification", objectId);
        }
        await db.delete("Notification", { objectId });
        return { success: true };
      },

      /**
       * Crea un SSE stream para un usuario. El cliente hace GET /zen/notifications/stream.
       * `stillOpen`: whether the session that opened it still holds; the stream ends once it does not.
       */
      createStream(userId: string, stillOpen?: () => Promise<boolean>): Response {
        // Over the cap, a 429 (code 155): the client closes a stream it no longer uses, or retries later.
        if ((clients.get(userId)?.length ?? 0) >= MAX_STREAMS_PER_USER) {
          throw ZenithErrors.rateLimited();
        }
        if (openStreams >= MAX_STREAMS_TOTAL) throw ZenithErrors.rateLimited();
        let controller: ReadableStreamDefaultController<string>;
        let timer: ReturnType<typeof setInterval>;
        let beats = 0;
        let ended = false;
        const end = () => {
          if (ended) return;
          ended = true;
          clearInterval(timer);
          const list = (clients.get(userId) ?? []).filter((c) => c !== controller);
          if (list.length) clients.set(userId, list);
          else clients.delete(userId);
          openStreams--;
        };
        const beat = async () => {
          try {
            controller.enqueue(`: heartbeat\n\n`);
            // A session that could not be checked right now is checked again next time.
            if (
              stillOpen && ++beats % BEATS_PER_CHECK === 0 && !await stillOpen().catch(() => true)
            ) {
              end();
              controller.close();
            }
          } catch { /* the client left meanwhile */ }
        };
        const stream = new ReadableStream<string>({
          start(ctrl) {
            controller = ctrl;
            clients.set(userId, [...clients.get(userId) ?? [], ctrl]);
            openStreams++;
            ctrl.enqueue(`: heartbeat\n\n`);
            timer = setInterval(() => void beat(), HEARTBEAT_MS);
            Deno.unrefTimer(timer as unknown as number);
          },
          cancel: end,
        });
        return new Response(stream.pipeThrough(new TextEncoderStream()), {
          headers: {
            "content-type": "text/event-stream",
            "cache-control": "private, no-store",
            "connection": "keep-alive",
            "x-accel-buffering": "no", // Nginx: deshabilitar buffering
          },
        });
      },
    };

    /** The signed-in caller, or the refusal: these routes act on the caller's own notifications. */
    const me = (ctx: any): string => {
      const u = ctx?.user?.objectId;
      if (!u) throw ZenithErrors.unauthorized("Notifications need a signed-in user.");
      return String(u);
    };

    // Reading, marking and deleting are the caller's own notifications (access user; another user's is a 404).
    // Creating one for somebody else stays master: a user could otherwise send anyone a notification that looks
    // like the system's. API keys are not accepted: a key is a service, not the user the notifications are for.
    const notifications_routes = [
      {
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/notifications",
        readOnly: false,
        _openapi: { summary: "Lista las notificaciones del usuario", tags: ["Notifications"] },
        handler: async (req: Request, ctx: any) => {
          try {
            return jsonRes(await api.list(me(ctx), queryParams(new URL(req.url))));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "PUT" as const,
        path: "/zen/notifications/:objectId/read",
        _openapi: { summary: "Marca una notificación como leída", tags: ["Notifications"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/notifications/:objectId/read", req.url)!;
            if (ctx?.master) return jsonRes(await api.markRead(p.objectId, "", true));
            return jsonRes(await api.markRead(p.objectId, me(ctx)));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "POST" as const,
        path: "/zen/notifications/read-all",
        _openapi: {
          summary: "Marca todas las notificaciones como leídas",
          tags: ["Notifications"],
        },
        handler: async (_req: Request, ctx: any) => {
          try {
            return jsonRes(await api.markAllRead(me(ctx)));
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "DELETE" as const,
        path: "/zen/notifications/:objectId",
        _openapi: { summary: "Borra una notificación", tags: ["Notifications"] },
        handler: async (req: Request, ctx: any) => {
          try {
            const p = pathParams("/zen/notifications/:objectId", req.url)!;
            if (ctx?.master) await api.delete(p.objectId, "", true);
            else await api.delete(p.objectId, me(ctx));
            return new Response(null, { status: 204 });
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "POST" as const,
        path: "/zen/notifications",
        _openapi: {
          summary: "Crea una notificación",
          description: "Para administradores y agentes.",
          tags: ["Notifications"],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            if (!ctx.master && !ctx.user) return errRes(ZenithErrors.unauthorized());
            const b = await req.json();
            return jsonRes(await api.create(b.userId, b), 201);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        access: "user" as const,
        method: "GET" as const,
        path: "/zen/notifications/stream",
        // A stream of a user's notifications: nothing in it can be redacted.
        readOnly: false,
        _openapi: {
          summary: "Notificaciones en tiempo real (SSE)",
          tags: ["Notifications"],
        },
        handler: async (req: Request, ctx: any) => {
          try {
            // Only the master may name the user (`?userId=`); a user streams its own. Before, the query
            // parameter worked for anyone, so it would have opened every user's stream.
            const named = new URL(req.url).searchParams.get("userId");
            const token = ctx?.auth && extractSessionToken(req, ctx);
            const check = token && sessionAuthenticator(deps.traits["authentication"]);
            return api.createStream(
              ctx?.master && named ? named : me(ctx),
              check ? async () => !!await check(token) : undefined,
            );
          } catch (e) {
            return errRes(e);
          }
        },
      },
    ];

    describeBodies(notifications_routes, {
      "PUT /zen/notifications/:objectId/read": null,
      "POST /zen/notifications/read-all": null,
      "POST /zen/notifications": object({
        userId: "string!",
        body: "string!",
        title: "string",
        type: "string",
        link: "string",
        targetClassName: "string",
        targetId: "string",
        source: "string",
        tenantId: "string",
      }),
    });

    const notification = stored(NOTIFICATION_SCHEMA.Notification);
    describeAnswers(notifications_routes, {
      "GET /zen/notifications": results(notification, {
        unreadCount: "integer!",
        total: "integer!",
      }),
      "PUT /zen/notifications/:objectId/read": notification,
      "POST /zen/notifications/read-all": object({ markedRead: "integer!" }),
      "DELETE /zen/notifications/:objectId": null,
      "POST /zen/notifications": { 201: notification },
      "GET /zen/notifications/stream": content("text/event-stream"),
    });

    return { notifications_routes, notifications: api };
  },
});
