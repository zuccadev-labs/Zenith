/**
 * The event log, on top of the event bus (`event-bus.trait.ts`): every event of the bus is stored in `_Event`, can be
 * read back in order (`/events/replay`) and, with `events.kafka`, goes on to a Kafka topic. Optional
 * (`features.events`); the bus itself is core, so the other traits publish and subscribe without this piece.
 *
 * Kafka is fed from the log, not from the bus: an event waits in `_Event` until the brokers have it, through restarts
 * and broker failures. At least once, so a consumer dedupes by the event's `id`.
 */
import { asRequest } from "../../core/context.ts";
import { describeAnswers, listOf, object } from "../../core/openapi-body.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import type {
  KafkaAdapter,
  KafkaConnection,
  KafkaMessage,
} from "../../adapters/events/kafka.adapter.ts";
import { durableWorker } from "../../core/durable-worker.ts";
import { ZenithErrors } from "../../core/errors.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { errRes, jsonObject, jsonRes } from "../../core/trait-utils.ts";
import { isRedactedKey, isSensitiveKey, REDACTED } from "../../security/sanitize.ts";
import type { OutboxRecord } from "../../core/outbox.ts";
import { classOfEvent } from "../automation/automation.trait.ts";
import { backoffMs } from "../queue/job.queue.trait.ts";

/** The event log (`events` in the configuration, with `features.events`). */
export interface EventsConfig {
  /** Events older than this are deleted. Without it they stay. */
  readonly retentionDays?: number;
  /** Sends the events to Kafka and reads topics from it. Off without it. */
  readonly kafka?: Omit<KafkaConnection, "clientId"> & {
    /** Default: the appId. */
    readonly clientId?: string;
    /** Topic the events go to. Default: `<appId>.events`. */
    readonly topic?: string;
    /** Names to send, exact or ending in `*` (`Order.*`). Default: all. */
    readonly names?: readonly string[];
    /** Topics to read: each message is the event `kafka.<topic>` of the bus. */
    readonly consume?: readonly string[];
    /** Consumer group that shares the reading among replicas. Default: the appId. */
    readonly groupId?: string;
  };
}

/** An event as the log returns it. */
export interface LoggedEvent {
  objectId: string;
  event: string;
  payload: unknown;
  /** Unix milliseconds. */
  timestamp: number;
}

interface EventRow extends LoggedEvent, OutboxRecord {
  readonly lastError?: string | null;
}

const LOG = "_Event";
const TTL_INDEX = "retention";
const MAX_REPLAY = 10_000;
/** Kafka's default message limit is 1 MiB, envelope included. */
const MAX_MESSAGE_BYTES = 1_000_000;
const TOPIC = /^[A-Za-z0-9._-]{1,249}$/;
/** Events that came from Kafka: they are never sent back. */
const FROM_KAFKA = "kafka.";

/**
 * What the log keeps, and Kafka gets: plain JSON, with the engine's own rules for what never leaves in clear
 * (security/sanitize.ts), at any depth and whatever the value is. `code` stays: here it is a coupon or a country, and
 * not the code of an OAuth exchange.
 */
function storable(payload: unknown): unknown {
  if (payload === undefined) return null;
  return JSON.parse(
    // The null says "not a text" to isRedactedKey, which is when it lets `code` through.
    JSON.stringify(
      payload,
      (k, v) => isSensitiveKey(k) || isRedactedKey(k, [], null) ? REDACTED : v,
    ),
  );
}

function checkConfig(c: EventsConfig): void {
  const bad = (m: string) => new Error(`events.${m}`);
  if (
    c.retentionDays !== undefined && !(Number.isInteger(c.retentionDays) && c.retentionDays > 0)
  ) {
    throw bad("retentionDays must be a whole number from 1.");
  }
  const k = c.kafka;
  if (!k) return;
  if (
    !Array.isArray(k.brokers) || !k.brokers.length ||
    k.brokers.some((b) => typeof b !== "string" || !/^(\[[\da-f:]+\]|[\w.-]+):\d{1,5}$/i.test(b))
  ) throw bad('kafka.brokers must be a list of "host:port".');
  for (const t of [...(k.topic === undefined ? [] : [k.topic]), ...(k.consume ?? [])]) {
    if (!TOPIC.test(t)) throw bad(`kafka: ${JSON.stringify(t)} is not a topic name.`);
  }
  if (k.sasl) {
    if (!["PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"].includes(k.sasl.mechanism)) {
      throw bad("kafka.sasl.mechanism must be PLAIN, SCRAM-SHA-256 or SCRAM-SHA-512.");
    }
    if (!k.sasl.username || !k.sasl.password) {
      throw bad("kafka.sasl needs username and password.");
    }
  }
}

/** Unix milliseconds or ISO 8601, from the query string. */
function timeParam(q: URLSearchParams, name: string): number | undefined {
  const v = q.get(name);
  if (!v) return undefined;
  const ms = /^\d+$/.test(v) ? Number(v) : Date.parse(v);
  if (!Number.isFinite(ms)) {
    throw ZenithErrors.invalidRequest(`${name} must be Unix milliseconds or an ISO 8601 date.`);
  }
  return ms;
}

/**
 * @barrits-trait ZenithEventStreaming
 * @barrits-summary ZenithEventStreaming
 * @barrits-provides events-routes, eventStore
 * @barrits-consumes db, events
 * @barrits-tags uses:field-encryption
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const EventStreamingTrait = createTraitDescriptor({
  name: "ZenithEventStreaming",
  provides: ["events-routes", "eventStore"],
  consumes: ["db", "events"],
  tags: ["uses:field-encryption"],
  runtimes: ["deno"],
  summary:
    "Event log on top of the core event bus: every event in _Event, read back in order, and sent to Kafka when configured.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const bus = deps.traits["events"];

    let config: EventsConfig = {};
    let appId = "";
    let topic = "";
    let kafka: KafkaAdapter | undefined;

    const forwards = (name: string): boolean => {
      if (!config.kafka || name.startsWith(FROM_KAFKA)) return false;
      const names = config.kafka.names;
      return !names ||
        names.some((n) => n.endsWith("*") ? name.startsWith(n.slice(0, -1)) : n === name);
    };

    /** A class with sensitive fields keeps them sealed in the log and in Kafka (fieldEncryption). */
    const crypt = async (how: "sealEvent" | "openEvent", event: string, payload: unknown) => {
      const crypto = deps.traits["field-encryption"];
      const className = (payload as { className?: unknown } | null)?.className ??
        classOfEvent(event);
      if (
        !crypto?.[how] || typeof className !== "string" || !payload || typeof payload !== "object"
      ) {
        return payload;
      }
      return (await crypto[how]({ className, object: payload })).object;
    };

    const record = async (e: { event: string; payload: unknown; timestamp: number }) => {
      await db.create(LOG, {
        event: e.event,
        payload: await crypt("sealEvent", e.event, storable(e.payload)),
        timestamp: e.timestamp,
        ...(forwards(e.event)
          ? { status: "pending", attempts: 0, nextAttemptAt: new Date(e.timestamp).toISOString() }
          : {}),
      });
    };

    /** The event `emit` has already stored, so the bus's listener below does not store it again. */
    const stored = new AsyncLocalStorage<{ event: string; payload: unknown }>();
    bus.on("*", async (e: { event: string; payload: unknown; timestamp: number }) => {
      const s = stored.getStore();
      if (s && s.event === e.event && s.payload === e.payload) return;
      // The bus logs a failure here: who emitted has already done its work.
      await record(e);
    });

    const worker = durableWorker<EventRow>({
      db,
      cls: LOG,
      name: "events",
      enabled: () => kafka !== undefined,
      concurrency: 100,
      pollMs: 500,
      run: async (row) => {
        const value = JSON.stringify({
          id: row.objectId,
          appId,
          event: row.event,
          timestamp: row.timestamp,
          payload: row.payload,
        });
        if (new TextEncoder().encode(value).length > MAX_MESSAGE_BYTES) {
          return { status: "failed", lastError: "The event is larger than a Kafka message." };
        }
        try {
          const id = (row.payload as { objectId?: unknown } | null)?.objectId;
          await kafka!.publish(topic, {
            key: typeof id === "string" ? id : row.event,
            value,
            headers: { event: row.event },
          });
          return { status: "sent", lastError: null };
        } catch (e) {
          const lastError = (e as Error).message;
          // The first failure of each event is enough: they are all tried again until the brokers answer.
          if (row.attempts === 1) {
            console.warn(`[events] ${row.event} waits in ${LOG}: ${lastError}`);
          }
          return {
            lastError,
            nextAttemptAt: new Date(Date.now() + backoffMs(row.attempts ?? 1)).toISOString(),
          };
        }
      },
    });

    /** MongoDB deletes old events by itself. Its index keeps the days it was made with, so a change makes it again. */
    const applyRetention = async () => {
      if (!db.supports("createIndex")) return;
      const make = () =>
        db.createIndex(LOG, { createdAt: 1 }, {
          name: TTL_INDEX,
          expireAfterSeconds: config.retentionDays! * 86_400,
        });
      try {
        if (config.retentionDays) await make();
        else await db.dropIndex(LOG, TTL_INDEX);
      } catch (e) {
        const code = (e as { code?: number }).code;
        if (code === 27) return; // there was none
        if (code !== 85) throw e;
        await db.dropIndex(LOG, TTL_INDEX);
        await make();
      }
    };

    const received = async (m: KafkaMessage) => {
      let value: unknown = m.value;
      try {
        value = JSON.parse(m.value);
      } catch { /* not JSON: it stays as text */ }
      await traitApi.emit(`${FROM_KAFKA}${m.topic}`, { ...m, value });
    };

    const traitApi = {
      /** Checks the configuration; a wrong one stops the boot. The brokers may be down: events wait for them. */
      configure: (c: EventsConfig, o: { appId: string }): void => {
        checkConfig(c);
        config = c;
        appId = o.appId;
        topic = c.kafka?.topic ?? `${o.appId.replace(/[^A-Za-z0-9._-]/g, "_")}.events`;
      },

      startBackground: async (): Promise<void> => {
        await ensureIndexes(db, "events", [
          [LOG, { event: 1, timestamp: 1 }],
          [LOG, { timestamp: 1 }],
          [LOG, { status: 1, nextAttemptAt: 1 }],
        ]);
        await applyRetention();
        if (!config.kafka) return;
        const { createKafkaAdapter } = await asRequest(() =>
          import("../../adapters/events/kafka.adapter.ts")
        );
        const { brokers, tls, sasl, clientId, consume, groupId } = config.kafka;
        kafka = createKafkaAdapter({ brokers, tls, sasl, clientId: clientId ?? appId });
        worker.start();
        if (consume?.length) kafka.consume(consume, groupId ?? appId, received);
      },

      stopBackground: async (): Promise<void> => {
        await worker.stop();
      },

      closeConnections: async (): Promise<void> => await kafka?.close(),

      /** Stores the event, then hands it to the bus. Throws when it cannot be stored, and nobody hears it. */
      emit: async (eventName: string, payload: unknown): Promise<void> => {
        await record({ event: eventName, payload, timestamp: Date.now() });
        await stored.run({ event: eventName, payload }, () => bus.emit(eventName, payload));
      },

      /** The stored events, oldest first. */
      replay: async (
        filter: {
          eventName?: string;
          fromTimestamp?: number;
          toTimestamp?: number;
          limit?: number;
          skip?: number;
        } = {},
      ): Promise<LoggedEvent[]> => {
        const { eventName, fromTimestamp, toTimestamp } = filter;
        const where: Record<string, unknown> = eventName ? { event: eventName } : {};
        if (fromTimestamp !== undefined || toTimestamp !== undefined) {
          where.timestamp = {
            ...(fromTimestamp !== undefined ? { $gte: fromTimestamp } : {}),
            ...(toTimestamp !== undefined ? { $lte: toTimestamp } : {}),
          };
        }
        const rows: EventRow[] = await db.find(LOG, where, {
          order: "timestamp,objectId",
          limit: Math.min(filter.limit ?? MAX_REPLAY, MAX_REPLAY),
          skip: filter.skip ?? 0,
        });
        return await Promise.all(rows.map(async (r) => ({
          objectId: r.objectId,
          event: r.event,
          payload: await crypt("openEvent", r.event, r.payload),
          timestamp: r.timestamp,
        })));
      },
    };

    const events_routes = [
      {
        method: "POST" as const,
        path: "/events/emit",
        access: "master" as const,
        _openapi: {
          summary: "Emite un evento de dominio propio",
          description:
            "Responde cuando el evento está guardado y sus suscriptores de esta réplica han terminado.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["event"],
                  properties: { event: { type: "string" }, payload: {} },
                },
              },
            },
          },
        },
        handler: async (req: Request) => {
          try {
            const { event, payload } = await jsonObject(req);
            if (typeof event !== "string" || !event || event === "*" || event.length > 200) {
              throw ZenithErrors.invalidRequest("event must be a name of 1 to 200 characters.");
            }
            await traitApi.emit(event, payload);
            return jsonRes({ emitted: true });
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "GET" as const,
        path: "/events/replay",
        // Whole payloads, whatever they hold.
        readOnly: false,
        access: "master" as const,
        _openapi: {
          summary: "Lee el registro de eventos",
          description:
            `Del más antiguo al más nuevo, hasta \`limit\` (${MAX_REPLAY} por defecto y como mucho). \`from\` y \`to\` son milisegundos Unix o fechas ISO 8601.`,
          parameters: ["eventName", "from", "to", "limit", "skip"].map((name) => ({
            name,
            in: "query",
            schema: { type: name === "limit" || name === "skip" ? "integer" : "string" },
          })),
        },
        handler: async (req: Request) => {
          try {
            const q = new URL(req.url).searchParams;
            const count = (name: string, min: number) => {
              const v = q.get(name);
              if (v === null) return undefined;
              if (!/^\d{1,9}$/.test(v) || Number(v) < min) {
                throw ZenithErrors.invalidRequest(`${name} must be a whole number from ${min}.`);
              }
              return Number(v);
            };
            return jsonRes({
              events: await traitApi.replay({
                eventName: q.get("eventName") ?? undefined,
                fromTimestamp: timeParam(q, "from"),
                toTimestamp: timeParam(q, "to"),
                limit: count("limit", 1),
                skip: count("skip", 0),
              }),
            });
          } catch (e) {
            return errRes(e);
          }
        },
      },
    ];

    describeAnswers(events_routes, {
      "POST /events/emit": object({ emitted: "boolean!" }),
      "GET /events/replay": object({
        events: listOf(object({
          objectId: "string!",
          event: "string!",
          payload: "any!",
          timestamp: "integer! Milisegundos Unix",
        })),
      }, { required: ["events"] }),
    });

    return {
      "events-routes": events_routes,
      "eventStore": traitApi,
    };
  },
});
