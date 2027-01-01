/**
 * Webhooks salientes de Zenith: cada evento del bus llega, firmado, a los endpoints suscritos.
 *
 * - **Formato:** Standard Webhooks 1.0. Cuerpo `{ type, timestamp, data }` y cabeceras `webhook-id`,
 *   `webhook-timestamp` y `webhook-signature` (`security/webhook-signature.ts`). Un receptor lo verifica
 *   con la biblioteca oficial de su lenguaje.
 * - **Entrega:** outbox en la base de datos, con reintentos durante unas 75 h y desactivación de los
 *   endpoints que fallan siempre (`webhook.delivery.ts`). Protección SSRF y 15 s por intento
 *   (`security/outbound-http.ts`).
 * - **Secretos:** uno por endpoint (`whsec_…`). Se cifran en reposo con `WEBHOOK_SECRETS_KEY` (AES-256-GCM)
 *   y solo se muestran al crear o rotar. La rotación mantiene el anterior durante el periodo de gracia y
 *   firma con los dos.
 * - **API** (solo master key, como `/hooks` en Parse Server y `/zen/api-keys`):
 *   - `/zen/webhooks`: CRUD;
 *   - `/pause`, `/resume`, `/test` y `/rotate-secret`;
 *   - mensajes, intentos, reentrega de un mensaje y recuperación de los fallidos desde una fecha.
 * - **Verificación de endpoints** (extensión de Standard Webhooks): un endpoint nuevo empieza
 *   `unverified` y no recibe nada hasta que `POST /zen/webhooks/:id/verify` le manda un desafío y responde
 *   con la clave derivada de su secreto. Así consta que quien opera la URL aceptó los webhooks y tiene el
 *   secreto correcto. Cambiar la URL lo devuelve a `unverified`. `ZENITH_WEBHOOKS_VERIFY=0` lo desactiva.
 * - **En caliente:** con la pieza `webhooks` apagada (`/zen/features`) no se encolan ni se entregan
 *   mensajes. Un endpoint pausado acumula los mensajes y los entrega al reanudarse; uno sin verificar
 *   no recibe eventos, porque todavía no consta su consentimiento.
 */
import {
  describeAnswers,
  describeBodies,
  listOf,
  object,
  results,
  stored,
} from "../../core/openapi-body.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { ensureRetention } from "../../core/retention.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import {
  defineTraitClasses,
  errRes,
  jsonRes,
  NO_CONTENT,
  now,
  pathParams,
  sortResults,
} from "../../core/trait-utils.ts";
import {
  isSealed,
  previousKey,
  randomBytes,
  seal,
  toBase64Url,
  unsealEither,
} from "../../core/crypto.ts";
import {
  generateChallenge,
  generateWebhookSecret,
  verifyEndpointVerificationResponse,
  WEBHOOK_CHALLENGE_HEADER,
  WEBHOOK_CHALLENGE_RESPONSE_HEADER,
  webhookHeaders,
} from "../../security/webhook-signature.ts";
import {
  checkOutboundUrl,
  OutboundBlockedError,
  type OutboundPolicy,
  safeFetch,
  webhookOutboundPolicy,
} from "../../security/outbound-http.ts";
import { productionMode } from "../../core/pipeline.ts";
import { sanitizePayload } from "../../security/sanitize.ts";
import {
  ATTEMPT_CLASS,
  closeOrphans,
  type DeliveryDeps,
  deliveryWorker,
  ENDPOINT_CLASS,
  MESSAGE_CLASS,
} from "./webhook.delivery.ts";

const WEBHOOK_SCHEMA = {
  [ENDPOINT_CLASS]: {
    name: { type: "String", required: true },
    url: { type: "String", required: true },
    description: { type: "String" },
    events: { type: "Array", required: true }, // ["Contact.created", "Deal.*", "*"]
    status: { type: "String", defaultValue: "active" }, // unverified | active | paused | disabled
    verifiedAt: { type: "Date" },
    secrets: { type: "Array" }, // [{ value: cifrado, createdAt, expiresAt? }], el actual primero
    headers: { type: "Object", defaultValue: {} },
    exhaustedCount: { type: "Number", defaultValue: 0 },
    lastError: { type: "String" },
    disabledReason: { type: "String" },
    disabledAt: { type: "Date" },
  },
  [MESSAGE_CLASS]: {
    messageId: { type: "String", required: true }, // webhook-id: estable entre reintentos
    endpointId: { type: "String", required: true },
    type: { type: "String", required: true },
    body: { type: "String", required: true }, // los bytes exactos que se firman, cifrados con WEBHOOK_SECRETS_KEY
    status: { type: "String", defaultValue: "pending" }, // pending | succeeded | failed
    attempts: { type: "Number", defaultValue: 0 },
    nextAttemptAt: { type: "Date" },
    leaseUntil: { type: "Date" },
    lastStatusCode: { type: "Number" },
    lastError: { type: "String" },
    deliveredAt: { type: "Date" },
  },
  [ATTEMPT_CLASS]: {
    messageId: { type: "String", required: true },
    endpointId: { type: "String", required: true },
    attempt: { type: "Number", required: true },
    statusCode: { type: "Number" },
    durationMs: { type: "Number" },
    error: { type: "String" },
    response: { type: "String" }, // primeros 512 caracteres
    at: { type: "Date" },
  },
} as const;

/** `Contact.created`, `Deal.*`, `*` (identificadores `[A-Za-z0-9_]`, separados por puntos). */
const EVENT_PATTERN = /^(\*|[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*(\.\*)?)$/;
/** Cabeceras que pone Zenith y no se pueden sustituir. */
const RESERVED_HEADERS = new Set([
  "webhook-id",
  "webhook-timestamp",
  "webhook-signature",
  "content-type",
  "content-length",
  "host",
  "user-agent",
]);
const MAX_BODY_BYTES = 256 * 1024;
const ENDPOINT_CACHE_MS = 5_000;
const WORKER_INTERVAL_MS = 1_000;
/** The due messages (every second), and an endpoint's messages and attempts. */
const WEBHOOK_INDEXES: Parameters<typeof ensureIndexes>[2] = [
  [MESSAGE_CLASS, { status: 1, endpointId: 1, nextAttemptAt: 1 }],
  [MESSAGE_CLASS, { endpointId: 1, createdAt: -1 }],
  [MESSAGE_CLASS, { endpointId: 1, messageId: 1 }],
  [ATTEMPT_CLASS, { endpointId: 1, messageId: 1 }],
];

// Shared with the Cloud Code Hooks (security/sanitize.ts); re-exported for existing callers.
export { sanitizePayload } from "../../security/sanitize.ts";

export function matchesEvent(patterns: readonly string[], type: string): boolean {
  return patterns.some((p) =>
    p === "*" || p === type || (p.endsWith(".*") && type.startsWith(p.slice(0, -1)))
  );
}

const bad = (msg: string) => ZenithErrors.validationFailed(msg);
const newMessageId = () => `msg_${toBase64Url(randomBytes(16))}`;

export interface WebhookManagerOptions {
  /** Destinos permitidos. Por defecto, `webhookOutboundPolicy` (`ZENITH_WEBHOOKS_ALLOW_HOSTS`, `…_ALLOW_PRIVATE`). */
  readonly policy?: OutboundPolicy;
  /** Clave de cifrado de los secretos. Por defecto, `WEBHOOK_SECRETS_KEY`. */
  readonly secretsKey?: string;
  /** The one before, while it changes. By default, `WEBHOOK_SECRETS_KEY_PREVIOUS`. */
  readonly formerSecretsKey?: string;
  readonly fetcher?: DeliveryDeps["fetcher"];
  readonly now?: () => number;
  /** Production rules (no plaintext secrets, `ZENITH_WEBHOOKS_ALLOW_PRIVATE` ignored). Default: the boot's mode. */
  readonly production?: boolean;
  /** Endpoints start unverified until they answer a challenge. Default: on (`ZENITH_WEBHOOKS_VERIFY=0` turns it off). */
  readonly requireVerification?: boolean;
}

function envFlag(name: string): string | undefined {
  try {
    return Deno.env.get(name);
  } catch {
    return undefined;
  }
}

/** Un trait de webhooks con opciones (pruebas, desarrollo). `WebhookManagerTrait` es el de producción. */
export function createWebhookManagerTrait(options: WebhookManagerOptions = {}): AnyTraitDescriptor {
  return createTraitDescriptor({
    name: "ZenithWebhookManager",
    provides: ["webhook_mgmt_routes", "webhookManager"],
    consumes: ["db"],
    tags: ["uses:events", "uses:runtime-features", "uses:metric-registry", "uses:schema"],
    state: [],
    runtimes: ["deno"],
    summary:
      "Outgoing webhooks (Standard Webhooks): signed deliveries from a database outbox with ~75 h of retries, SSRF protection, secret rotation, message log, redelivery and recovery.",

    create: (deps: Record<string, any>) => {
      const db = deps.traits["db"];
      const events = deps.traits["events"];
      const features = deps.traits["runtime-features"];
      const metrics = deps.traits["metric-registry"];
      const clock = options.now ?? Date.now;
      const production = options.production ?? productionMode();
      const policy: OutboundPolicy = options.policy ?? webhookOutboundPolicy(production, envFlag);
      const secretsKey = options.secretsKey ?? envFlag("WEBHOOK_SECRETS_KEY");
      const formerKey = options.formerSecretsKey ?? previousKey("WEBHOOK_SECRETS_KEY");
      if (!secretsKey && production) {
        console.warn(
          "[webhooks] WEBHOOK_SECRETS_KEY is not set: creating a webhook endpoint or rotating its secret is refused in production.",
        );
      }
      const requireVerification = options.requireVerification ??
        envFlag("ZENITH_WEBHOOKS_VERIFY") !== "0";
      let warnedPlain = false;

      // The classes this trait keeps its data in: in /schemas, closed through /classes.
      defineTraitClasses(deps, "ZenithWebhookManager", WEBHOOK_SCHEMA);

      const enabled = () => !features?.isEnabled || features.isEnabled("webhooks");

      // ── Secretos ───────────────────────────────────────────────────────────
      /** Production never stores a new endpoint secret in plaintext: refuse before anything is written. */
      const requireSecretsKey = () => {
        if (!secretsKey && production) {
          throw new ZenithError(
            ZenithErrorCode.WEBHOOK_ERROR,
            "WEBHOOK_SECRETS_KEY is not set: webhook secrets are not stored unencrypted in production.",
            500,
          );
        }
      };
      const protect = async (secret: string, endpointId: string) => {
        if (secretsKey) return await seal(secretsKey, secret, `webhook:${endpointId}`);
        requireSecretsKey();
        if (!warnedPlain) {
          warnedPlain = true;
          console.warn(
            "[webhooks] WEBHOOK_SECRETS_KEY is not set: endpoint secrets are stored unencrypted.",
          );
        }
        return secret;
      };
      const reveal = async (value: string, endpointId: string) => {
        if (!isSealed(value)) return value;
        if (!secretsKey) {
          throw new Error("A webhook secret is encrypted but WEBHOOK_SECRETS_KEY is not set.");
        }
        return (await unsealEither(secretsKey, formerKey, value, `webhook:${endpointId}`)).text;
      };
      /** Seals with the key of now the endpoint secrets the key before sealed, so that one can be taken away. */
      const renewSecrets = async () => {
        if (!secretsKey || !formerKey) return;
        let renewed = 0;
        for (const ep of await db.find(ENDPOINT_CLASS, {}, { limit: 100_000 })) {
          let changed = false;
          const secrets = await Promise.all((ep.secrets ?? []).map(async (s: any) => {
            if (!isSealed(s.value)) return s;
            const { text, old } = await unsealEither(
              secretsKey,
              formerKey,
              s.value,
              `webhook:${ep.objectId}`,
            );
            changed ||= old;
            return old ? { ...s, value: await protect(text, ep.objectId) } : s;
          }));
          // Only over what was read: a rotation made meanwhile stays.
          if (
            changed &&
            await db.updateIf(ENDPOINT_CLASS, ep.objectId, { updatedAt: ep.updatedAt }, { secrets })
          ) renewed++;
        }
        console.log(
          `[webhooks] WEBHOOK_SECRETS_KEY: ${renewed} endpoint(s) sealed with the new key.`,
        );
      };
      const secretsOf = async (endpoint: any): Promise<string[]> => {
        const t = clock();
        const live = (endpoint.secrets ?? []).filter((s: any) =>
          !s.expiresAt || Date.parse(s.expiresAt) > t
        );
        return await Promise.all(live.map((s: any) => reveal(s.value, endpoint.objectId)));
      };

      const redact = (ep: any) => {
        if (!ep) return ep;
        const { secrets, ...rest } = ep;
        return { ...rest, secretCount: (secrets ?? []).length };
      };

      // ── Endpoints (con caché corta para el reparto de eventos) ─────────────
      let cache: { at: number; list: any[] } | null = null;
      const invalidate = () => {
        cache = null;
      };
      const subscribed = async () => {
        if (!cache || clock() - cache.at > ENDPOINT_CACHE_MS) {
          const list = (await db.find(ENDPOINT_CLASS, {})).filter((e: any) =>
            e.status === "active" || e.status === "paused"
          );
          cache = { at: clock(), list };
        }
        return cache.list;
      };

      const validate = async (data: Record<string, any>, partial: boolean) => {
        const out: Record<string, any> = {};
        if (!partial || data.name !== undefined) {
          if (typeof data.name !== "string" || !data.name.trim() || data.name.length > 100) {
            throw bad("name: 1 to 100 characters.");
          }
          out.name = data.name.trim();
        }
        if (!partial || data.url !== undefined) {
          if (typeof data.url !== "string") throw bad("url is required.");
          try {
            await checkOutboundUrl(data.url, policy);
          } catch (e) {
            if (e instanceof OutboundBlockedError) throw bad(`url: ${e.message}`);
            throw e;
          }
          out.url = data.url;
        }
        if (!partial || data.events !== undefined) {
          const ev = data.events;
          if (
            !Array.isArray(ev) || ev.length === 0 || ev.length > 100 ||
            ev.some((p) => typeof p !== "string" || !EVENT_PATTERN.test(p))
          ) {
            throw bad(
              'events: a non-empty list of event types or patterns ("Contact.created", "Deal.*", "*").',
            );
          }
          out.events = [...new Set(ev)];
        }
        if (data.description !== undefined) {
          if (typeof data.description !== "string" || data.description.length > 500) {
            throw bad("description: up to 500 characters.");
          }
          out.description = data.description;
        }
        if (data.headers !== undefined) {
          const h = data.headers;
          if (
            typeof h !== "object" || h === null || Array.isArray(h) || Object.keys(h).length > 20
          ) throw bad("headers: an object with up to 20 entries.");
          for (const [k, v] of Object.entries(h)) {
            if (
              !/^[A-Za-z0-9-]{1,64}$/.test(k) || typeof v !== "string" || v.length > 1000 ||
              /[\r\n]/.test(v)
            ) throw bad(`headers: invalid header "${k}".`);
            if (RESERVED_HEADERS.has(k.toLowerCase())) {
              throw bad(`headers: "${k}" is set by Zenith.`);
            }
          }
          out.headers = h;
        }
        return out;
      };

      const endpointOrThrow = async (id: string) => {
        const ep = await db.read(ENDPOINT_CLASS, id);
        if (!ep) throw ZenithErrors.notFound(ENDPOINT_CLASS, id);
        return ep;
      };

      // ── Mensajes ──────────────────────────────────────────────────────────
      const enqueueFor = async (endpoint: any, type: string, data: unknown, at = clock()) => {
        const body = JSON.stringify({
          type,
          timestamp: new Date(at).toISOString(),
          data: sanitizePayload(data ?? null),
        });
        const tooLarge = new TextEncoder().encode(body).length > MAX_BODY_BYTES;
        const messageId = newMessageId();
        const stored = tooLarge
          ? JSON.stringify({ type, timestamp: new Date(at).toISOString(), data: null })
          : body;
        return await db.create(MESSAGE_CLASS, {
          messageId,
          endpointId: endpoint.objectId,
          type,
          // The event may carry sensitive fields (fieldEncryption), in the clear for the receiver: not in the database.
          body: secretsKey
            ? await seal(secretsKey, stored, `webhook-message:${messageId}`)
            : stored,
          status: tooLarge ? "failed" : "pending",
          attempts: 0,
          leaseUntil: null,
          nextAttemptAt: new Date(at).toISOString(),
          ...(tooLarge ? { lastError: `Payload larger than ${MAX_BODY_BYTES} bytes.` } : {}),
        });
      };

      /** Reparte un evento entre los endpoints suscritos. Devuelve cuántos mensajes encoló. */
      const publish = async (type: string, data: unknown): Promise<number> => {
        if (!enabled() || typeof type !== "string" || !type) return 0;
        const targets = (await subscribed()).filter((e) => matchesEvent(e.events ?? [], type));
        for (const ep of targets) await enqueueFor(ep, type, data);
        if (targets.length) kick();
        return targets.length;
      };

      // ── Trabajador ────────────────────────────────────────────────────────
      const deliveryDeps: DeliveryDeps = {
        db,
        secretsOf,
        bodyOf: async (m) => {
          if (!isSealed(m.body)) return m.body; // stored before 0.8.0, or without a key
          if (!secretsKey) {
            throw new Error("A webhook message is encrypted but WEBHOOK_SECRETS_KEY is not set.");
          }
          return (await unsealEither(
            secretsKey,
            formerKey,
            m.body,
            `webhook-message:${m.messageId}`,
          )).text;
        },
        policy,
        emit: (event, payload) => {
          void events?.emit?.(event, payload);
        },
        now: clock,
        ...(metrics ? { metrics } : {}),
        ...(options.fetcher ? { fetcher: options.fetcher } : {}),
      };
      /** Backlog gauges for dashboards and alerts (every 30 s with the worker). */
      const reportBacklog = async () => {
        if (!metrics) return;
        for (const status of ["pending", "failed"]) {
          metrics.gauge(
            "zenith_webhook_messages",
            await db.count(MESSAGE_CLASS, { status }),
            { status },
          );
        }
        metrics.gauge(
          "zenith_webhook_endpoints_disabled",
          await db.count(ENDPOINT_CLASS, { status: "disabled" }),
        );
      };
      // At 0 before the first one: the alert compares with it (ZenithWebhookEndpointDisabled).
      metrics?.increment("zenith_webhook_endpoints_disabled_total", {}, 0);
      const worker = deliveryWorker({ ...deliveryDeps, enabled, pollMs: WORKER_INTERVAL_MS });
      let housekeeping: ReturnType<typeof setInterval> | null = null;
      const kick = () => {
        if (housekeeping !== null) worker.poke();
      };

      if (events?.on) {
        // The bus hands wildcard subscribers the whole event ({ event, payload, timestamp }).
        events.on("*", (e: { event?: string; payload?: unknown }) => {
          if (!e?.event || e.event.startsWith("webhook.")) return; // no webhooks about webhook deliveries
          publish(e.event, e.payload).catch((err) =>
            console.warn(`[webhooks] could not enqueue ${e.event}: ${(err as Error).message}`)
          );
        });
      }

      const api = {
        publish,
        reportBacklog,
        /** Entrega lo vencido ahora (lo usa el trabajador; útil en pruebas). */
        deliverDue: () => worker.processDue(),
        startBackground() {
          if (housekeeping !== null) return;
          void ensureIndexes(db, "webhooks", WEBHOOK_INDEXES);
          void ensureRetention(db, "webhooks", MESSAGE_CLASS, ["succeeded", "failed"]);
          void ensureRetention(db, "webhooks", ATTEMPT_CLASS);
          void renewSecrets().catch((e) =>
            console.warn(`[webhooks] the secrets keep the key before: ${(e as Error).message}`)
          );
          worker.start();
          housekeeping = setInterval(() => {
            void closeOrphans(db).catch(() => {});
            void reportBacklog().catch(() => {});
          }, 30_000);
          Deno.unrefTimer(housekeeping);
        },
        /** Resolves when the deliveries in progress have ended. */
        stopBackground(): Promise<void> {
          if (housekeeping !== null) clearInterval(housekeeping);
          housekeeping = null;
          return worker.stop();
        },

        async list() {
          return { results: (await db.find(ENDPOINT_CLASS, {})).map(redact) };
        },
        async get(id: string) {
          return redact(await endpointOrThrow(id));
        },
        async create(data: Record<string, any>) {
          requireSecretsKey();
          const fields = await validate(data, false);
          const secret = generateWebhookSecret();
          const status = requireVerification ? "unverified" : "active";
          const ep = await db.create(ENDPOINT_CLASS, {
            ...fields,
            headers: fields.headers ?? {},
            status,
            exhaustedCount: 0,
            secrets: [],
          });
          await db.update(ENDPOINT_CLASS, { objectId: ep.objectId }, {
            secrets: [{ value: await protect(secret, ep.objectId), createdAt: now() }],
          });
          invalidate();
          return {
            ...redact({ ...ep, secrets: [1] }),
            secret,
            _secretWarning: "Store this secret now: it is not shown again.",
            ...(requireVerification
              ? {
                _verification:
                  `Configure the secret in the receiver, then POST /zen/webhooks/${ep.objectId}/verify.`,
              }
              : {}),
          };
        },
        async update(id: string, data: Record<string, any>) {
          const current = await endpointOrThrow(id);
          const fields = await validate(data, true);
          // A new URL may be operated by someone else: it must pass the check again.
          if (requireVerification && fields.url !== undefined && fields.url !== current.url) {
            Object.assign(fields, { status: "unverified", verifiedAt: null });
          }
          const updated = await db.update(ENDPOINT_CLASS, { objectId: id }, fields);
          invalidate();
          return redact(updated);
        },
        async setStatus(id: string, status: "active" | "paused") {
          const current = await endpointOrThrow(id);
          if (current.status === "unverified") {
            throw bad(`Endpoint ${id} is not verified: POST /zen/webhooks/${id}/verify first.`);
          }
          const patch = status === "active"
            ? { status, exhaustedCount: 0, disabledReason: null, disabledAt: null }
            : { status };
          const updated = await db.update(ENDPOINT_CLASS, { objectId: id }, patch);
          invalidate();
          if (status === "active") kick();
          return redact(updated);
        },
        async remove(id: string) {
          await endpointOrThrow(id);
          await db.delete(ENDPOINT_CLASS, { objectId: id });
          invalidate();
          await closeOrphans(db);
        },
        async rotateSecret(id: string, graceHours = 24) {
          if (!Number.isFinite(graceHours) || graceHours < 0 || graceHours > 24 * 7) {
            throw bad("graceHours: 0 to 168.");
          }
          requireSecretsKey();
          const ep = await endpointOrThrow(id);
          const secret = generateWebhookSecret();
          const until = new Date(clock() + graceHours * 3_600_000).toISOString();
          const previous = (ep.secrets ?? []).filter((s: any) =>
            !s.expiresAt || Date.parse(s.expiresAt) > clock()
          ).slice(0, 1);
          const secrets = [
            { value: await protect(secret, id), createdAt: now() },
            ...(graceHours > 0 ? previous.map((s: any) => ({ ...s, expiresAt: until })) : []),
          ];
          await db.update(ENDPOINT_CLASS, { objectId: id }, { secrets });
          invalidate();
          return {
            id,
            secret,
            previousValidUntil: graceHours > 0 && previous.length ? until : null,
          };
        },
        /**
         * Endpoint verification: a dedicated signed POST with `webhook-challenge` (never with a delivery).
         * The endpoint passes if it answers 2xx with the matching `webhook-challenge-response`.
         */
        async verify(id: string) {
          const ep = await endpointOrThrow(id);
          const secrets = await secretsOf(ep);
          const challenge = generateChallenge();
          const body = JSON.stringify({
            type: "webhook.endpoint.verification",
            timestamp: new Date(clock()).toISOString(),
            data: null,
          });
          let verified = false;
          let reason = "";
          try {
            const headers = {
              "content-type": "application/json",
              "user-agent": "Zenith-Webhooks/1.0",
              ...(await webhookHeaders(secrets, newMessageId(), body, clock())),
              [WEBHOOK_CHALLENGE_HEADER]: challenge,
            };
            const res = await (options.fetcher ?? safeFetch)(ep.url, {
              method: "POST",
              headers,
              body,
            }, policy);
            await res.body?.cancel();
            if (res.status < 200 || res.status >= 300) reason = `HTTP ${res.status}.`;
            else if (
              !(await verifyEndpointVerificationResponse(
                secrets,
                challenge,
                res.headers.get(WEBHOOK_CHALLENGE_RESPONSE_HEADER),
              ))
            ) {
              reason =
                `Missing or wrong ${WEBHOOK_CHALLENGE_RESPONSE_HEADER}: the receiver must answer the challenge with its secret.`;
            } else verified = true;
          } catch (e) {
            reason = (e as Error).name === "TimeoutError" ? "Timeout." : (e as Error).message;
          }
          if (!verified) return { id, verified: false, status: ep.status, reason };
          const patch = {
            verifiedAt: new Date(clock()).toISOString(),
            ...(ep.status === "unverified" ? { status: "active" } : {}),
          };
          await db.update(ENDPOINT_CLASS, { objectId: id }, patch);
          invalidate();
          kick();
          return { id, verified: true, status: ep.status === "unverified" ? "active" : ep.status };
        },
        async test(id: string) {
          const ep = await endpointOrThrow(id);
          const m = await enqueueFor(ep, "webhook.test", { message: "Test delivery from Zenith" });
          kick();
          return { messageId: m.messageId, status: "pending" };
        },
        async messages(id: string, status?: string) {
          await endpointOrThrow(id);
          const where: Record<string, unknown> = { endpointId: id };
          if (status) where.status = status;
          const results = await db.find(MESSAGE_CLASS, where, { order: "-createdAt", limit: 100 });
          return { results: results.map(({ body: _b, leaseUntil: _l, ...m }: any) => m) };
        },
        async attempts(id: string, messageId: string) {
          await endpointOrThrow(id);
          const results = sortResults(
            await db.find(ATTEMPT_CLASS, { endpointId: id, messageId }),
            "attempt",
          );
          return { results };
        },
        async redeliver(id: string, messageId: string) {
          await endpointOrThrow(id);
          const [m] = await db.find(MESSAGE_CLASS, { endpointId: id, messageId });
          if (!m) throw ZenithErrors.notFound(MESSAGE_CLASS, messageId);
          if (m.status === "pending") return { messageId, status: "pending" };
          // Same webhook-id: the receiver can recognise it as a duplicate.
          await db.update(MESSAGE_CLASS, { objectId: m.objectId }, {
            status: "pending",
            attempts: 0,
            nextAttemptAt: new Date(clock()).toISOString(),
            leaseUntil: null,
          });
          kick();
          return { messageId, status: "pending" };
        },
        /** Vuelve a encolar los mensajes fallidos desde `since` (recuperación tras una caída del receptor). */
        async recover(id: string, since: string) {
          await endpointOrThrow(id);
          const from = Date.parse(since);
          if (!Number.isFinite(from)) throw bad("since: an ISO 8601 date.");
          const where = {
            endpointId: id,
            status: "failed",
            createdAt: { $gte: new Date(from).toISOString() },
          };
          let requeued = 0;
          while (true) {
            // Without skip: the ones of each page stop being failed.
            const failed = await db.find(MESSAGE_CLASS, where, { order: "createdAt", limit: 200 });
            for (const m of failed) {
              await db.update(MESSAGE_CLASS, { objectId: m.objectId }, {
                status: "pending",
                attempts: 0,
                nextAttemptAt: new Date(clock()).toISOString(),
                leaseUntil: null,
              });
            }
            requeued += failed.length;
            if (failed.length < 200) break;
          }
          kick();
          return { requeued };
        },
      };

      const body = async (req: Request) => {
        try {
          return (await req.json()) ?? {};
        } catch {
          throw new ZenithError(ZenithErrorCode.INVALID_JSON, "Invalid JSON body.", 400);
        }
      };
      const route = (
        method: "GET" | "POST" | "PUT" | "DELETE",
        path: string,
        summary: string,
        run: (req: Request, p: Record<string, string>, ctx: any) => Promise<Response>,
      ) => ({
        method,
        path,
        access: "master" as const,
        ...(method === "GET" ? { readOnly: "mask-urls" as const } : {}),
        _openapi: { summary, tags: ["Webhooks"] },
        handler: async (req: Request, ctx: any) => {
          try {
            return await run(req, pathParams(path, req.url) ?? {}, ctx);
          } catch (e) {
            return errRes(e);
          }
        },
      });

      const webhook_mgmt_routes = [
        route(
          "GET",
          "/zen/webhooks",
          "Lista los endpoints de webhook. Nunca devuelve los secretos",
          async () => jsonRes(await api.list()),
        ),
        route(
          "POST",
          "/zen/webhooks",
          "Crea un endpoint. El secreto de firma se devuelve una sola vez",
          async (req) => jsonRes(await api.create(await body(req)), 201),
        ),
        route(
          "GET",
          "/zen/webhooks/:objectId",
          "Lee un endpoint",
          async (_r, p) => jsonRes(await api.get(p.objectId)),
        ),
        route(
          "PUT",
          "/zen/webhooks/:objectId",
          "Actualiza un endpoint. Su name, url, events, description o headers",
          async (req, p) => jsonRes(await api.update(p.objectId, await body(req))),
        ),
        route("DELETE", "/zen/webhooks/:objectId", "Borra un endpoint", async (_r, p) => {
          await api.remove(p.objectId);
          return NO_CONTENT;
        }),
        route(
          "POST",
          "/zen/webhooks/:objectId/pause",
          "Pausa las entregas. Los mensajes esperan hasta que se reanudan",
          async (_r, p) => jsonRes(await api.setStatus(p.objectId, "paused")),
        ),
        route(
          "POST",
          "/zen/webhooks/:objectId/resume",
          "Reanuda un endpoint. O vuelve a activar uno desactivado",
          async (_r, p) => jsonRes(await api.setStatus(p.objectId, "active")),
        ),
        route(
          "POST",
          "/zen/webhooks/:objectId/test",
          "Envía un mensaje webhook.test",
          async (_r, p) => jsonRes(await api.test(p.objectId), 202),
        ),
        route(
          "POST",
          "/zen/webhooks/:objectId/verify",
          "Verifica un endpoint (Standard Webhooks). Envía un challenge; una respuesta correcta activa un endpoint sin verificar",
          async (_r, p) => jsonRes(await api.verify(p.objectId)),
        ),
        route(
          "POST",
          "/zen/webhooks/:objectId/rotate-secret",
          "Rota el secreto de un endpoint. El nuevo se devuelve una sola vez. El anterior sigue firmando durante graceHours (24 por defecto)",
          async (req, p) => {
            const b = await body(req);
            return jsonRes(
              await api.rotateSecret(
                p.objectId,
                b.graceHours === undefined ? 24 : Number(b.graceHours),
              ),
            );
          },
        ),
        route(
          "GET",
          "/zen/webhooks/:objectId/messages",
          "Últimos mensajes de un endpoint. Filtro opcional ?status=pending|succeeded|failed",
          async (req, p) =>
            jsonRes(
              await api.messages(
                p.objectId,
                new URL(req.url).searchParams.get("status") ?? undefined,
              ),
            ),
        ),
        route(
          "GET",
          "/zen/webhooks/:objectId/messages/:messageId/attempts",
          "Intentos de entrega de un mensaje",
          async (_r, p, ctx) => {
            const { results } = await api.attempts(p.objectId, p.messageId);
            // What a receiver answers may repeat the record it was sent, in any form.
            return jsonRes({
              results: ctx?.readOnly ? results.map(({ response: _, ...a }: any) => a) : results,
            });
          },
        ),
        route(
          "POST",
          "/zen/webhooks/:objectId/messages/:messageId/redeliver",
          "Entrega de nuevo un mensaje. Con el mismo webhook-id",
          async (_r, p) => jsonRes(await api.redeliver(p.objectId, p.messageId), 202),
        ),
        route(
          "POST",
          "/zen/webhooks/:objectId/recover",
          "Vuelve a encolar los mensajes fallidos. Los creados desde una fecha: { since }",
          async (req, p) =>
            jsonRes(await api.recover(p.objectId, String((await body(req)).since ?? "")), 202),
        ),
      ];

      const EVENTS = listOf(
        { type: "string" },
        "Tipos de evento o patrones: `Contact.created`, `Deal.*`, `*`",
      );
      const endpoint = {
        description: "string",
        headers: { type: "object" as const, additionalProperties: { type: "string" as const } },
      };
      describeBodies(webhook_mgmt_routes, {
        "POST /zen/webhooks": object({
          ...endpoint,
          name: "string!",
          url: "string!",
          events: EVENTS,
        }, {
          required: ["events"],
        }),
        "PUT /zen/webhooks/:objectId": object({
          name: "string",
          url: "string",
          events: EVENTS,
          ...endpoint,
        }),
        "POST /zen/webhooks/:objectId/pause": null,
        "POST /zen/webhooks/:objectId/resume": null,
        "POST /zen/webhooks/:objectId/test": null,
        "POST /zen/webhooks/:objectId/verify": null,
        "POST /zen/webhooks/:objectId/rotate-secret": object({
          graceHours: "number Horas en las que el secreto anterior sigue firmando; 24 por defecto",
        }),
        "POST /zen/webhooks/:objectId/messages/:messageId/redeliver": null,
        "POST /zen/webhooks/:objectId/recover": object({ since: "date!" }),
      });

      const { secrets: _secrets, ...shown } = WEBHOOK_SCHEMA[ENDPOINT_CLASS];
      const { body: _body, leaseUntil: _lease, ...sent } = WEBHOOK_SCHEMA[MESSAGE_CLASS];
      const view = stored(shown, { secretCount: "integer Cuántos secretos firman ahora" });
      const queued = object({ messageId: "string!", status: "string!" });
      describeAnswers(webhook_mgmt_routes, {
        "GET /zen/webhooks": results(view),
        "POST /zen/webhooks": {
          201: stored(shown, {
            secretCount: "integer",
            secret: "string! Solo se devuelve esta vez",
            _secretWarning: "string",
            _verification: "string Lo que falta para que reciba mensajes",
          }),
        },
        "GET /zen/webhooks/:objectId": view,
        "PUT /zen/webhooks/:objectId": view,
        "DELETE /zen/webhooks/:objectId": null,
        "POST /zen/webhooks/:objectId/pause": view,
        "POST /zen/webhooks/:objectId/resume": view,
        "POST /zen/webhooks/:objectId/test": { 202: queued },
        "POST /zen/webhooks/:objectId/verify": object({
          id: "string!",
          verified: "boolean!",
          status: "string!",
          reason: "string",
        }),
        "POST /zen/webhooks/:objectId/rotate-secret": object({
          id: "string!",
          secret: "string! Solo se devuelve esta vez",
          previousValidUntil: "date?",
        }),
        "GET /zen/webhooks/:objectId/messages": results(stored(sent)),
        "GET /zen/webhooks/:objectId/messages/:messageId/attempts": results(
          stored(WEBHOOK_SCHEMA[ATTEMPT_CLASS]),
        ),
        "POST /zen/webhooks/:objectId/messages/:messageId/redeliver": { 202: queued },
        "POST /zen/webhooks/:objectId/recover": { 202: object({ requeued: "integer!" }) },
      });

      return { webhook_mgmt_routes, webhookManager: api };
    },
  });
}

/**
 * Webhook manager trait: endpoints subscribed to bus events receive them signed (Standard
 * Webhooks), through a database outbox with retries; managed under `/zen/webhooks`.
 *
 * @barrits-trait ZenithWebhookManager
 * @barrits-summary ZenithWebhookManager
 * @barrits-provides webhook_mgmt_routes, webhookManager
 * @barrits-consumes db
 * @barrits-tags uses:events, uses:runtime-features, uses:metric-registry, uses:schema
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const WebhookManagerTrait: AnyTraitDescriptor = createWebhookManagerTrait();
