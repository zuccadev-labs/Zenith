/**
 * @module @zenith/traits/webhooks/delivery
 *
 * Entrega de webhooks con una outbox en la base de datos: cada mensaje es un registro
 * (`ZenithWebhookMessage`) con su próximo intento. Sobrevive a reinicios, y varias instancias reparten el
 * trabajo sin duplicarlo, con el mecanismo de reclamo compartido con la cola de trabajos
 * (`core/durable-worker.ts`): un receptor lento ocupa un hueco y no frena a los demás.
 *
 * Reglas (Standard Webhooks, § Operational considerations):
 * - **Reintentos:** inmediato, 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 14 h, 20 h y 24 h, con ±10 % de
 *   jitter (unas 75 h en total).
 * - **Respuestas:**
 *   - 2xx es éxito;
 *   - 3xx es fallo (las redirecciones no se siguen);
 *   - 410 Gone desactiva el endpoint;
 *   - 429, 502 y 504 respetan `retry-after`;
 *   - cualquier otra es fallo y se reintenta.
 * - **Agotado:** el mensaje queda `failed`. Tras `DISABLE_AFTER_EXHAUSTED` mensajes agotados seguidos,
 *   el endpoint se desactiva y se avisa con el evento `webhook.endpoint.disabled`.
 * - **Tiempo por intento:** 15 s. La protección SSRF está en `security/outbound-http.ts`.
 */
import { type OutboundPolicy, redactUrlForLog, safeFetch } from "../../security/outbound-http.ts";
import { webhookHeaders } from "../../security/webhook-signature.ts";
import { durableWorker } from "../../core/durable-worker.ts";

export const MESSAGE_CLASS = "ZenithWebhookMessage";
export const ATTEMPT_CLASS = "ZenithWebhookAttempt";
export const ENDPOINT_CLASS = "ZenithWebhook";

/** Espera antes de cada intento (ms). El primero es inmediato. */
export const RETRY_SCHEDULE_MS: readonly number[] = [
  0,
  5_000,
  300_000,
  1_800_000,
  7_200_000,
  18_000_000,
  36_000_000,
  50_400_000,
  72_000_000,
  86_400_000,
];
/** Mensajes agotados seguidos tras los que se desactiva un endpoint. */
export const DISABLE_AFTER_EXHAUSTED = 5;
/** Lo que se guarda de la respuesta del receptor en el registro de intentos. */
const RESPONSE_SNIPPET = 512;

export type Outcome =
  | { kind: "success" }
  | { kind: "gone" }
  | { kind: "retry"; notBeforeMs?: number };

/** Qué hacer con una respuesta HTTP. */
export function classify(status: number, retryAfter: string | null, nowMs: number): Outcome {
  if (status >= 200 && status < 300) return { kind: "success" };
  if (status === 410) return { kind: "gone" };
  if (retryAfter && [429, 502, 503, 504].includes(status)) {
    const seconds = Number(retryAfter);
    const at = Number.isFinite(seconds) ? nowMs + seconds * 1000 : Date.parse(retryAfter);
    if (Number.isFinite(at)) {
      return { kind: "retry", notBeforeMs: Math.min(at, nowMs + 86_400_000) };
    }
  }
  return { kind: "retry" };
}

/** Cuándo toca el intento número `attempt` (1-based) tras uno fallido en `nowMs`; `null` si se agotaron. */
export function nextAttemptAt(
  attempt: number,
  nowMs: number,
  random: () => number = Math.random,
): number | null {
  const base = RETRY_SCHEDULE_MS[attempt];
  if (base === undefined) return null;
  const jitter = base * 0.1 * (random() * 2 - 1);
  return nowMs + Math.round(base + jitter);
}

export interface DeliveryDeps {
  readonly db: any;
  /** Secretos activos del endpoint, en claro (el actual primero). */
  readonly secretsOf: (endpoint: any) => Promise<string[]>;
  /** The exact bytes to send: a message is stored sealed when WEBHOOK_SECRETS_KEY is set. */
  readonly bodyOf: (message: any) => Promise<string>;
  readonly policy: OutboundPolicy;
  readonly emit?: (event: string, payload: unknown) => void;
  readonly now?: () => number;
  readonly fetcher?: typeof safeFetch;
  /** The observability registry (`metric-registry`), when the piece is loaded. */
  readonly metrics?: MetricSink;
}

/** The part of the metric registry the delivery uses. */
export interface MetricSink {
  increment(name: string, labels?: Record<string, string>, value?: number): void;
  histogram(name: string, value: number, labels?: Record<string, string>): void;
  gauge(name: string, value: number, labels?: Record<string, string>): void;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** The beginning of an answer, whatever its size: the rest is not read. */
async function snippetOf(res: Response): Promise<string> {
  const text = new TextDecoder();
  let out = "";
  const reader = res.body?.getReader();
  try {
    while (reader && out.length < RESPONSE_SNIPPET) {
      const { done, value } = await reader.read();
      if (done) break;
      out += text.decode(value, { stream: true });
    }
  } catch {
    // Cut halfway: what arrived.
  }
  await reader?.cancel().catch(() => {});
  return out.slice(0, RESPONSE_SNIPPET);
}

/**
 * Intenta entregar un mensaje que ya está reclamado (`message.attempts` cuenta este intento). Registra el intento,
 * actualiza el estado del endpoint y devuelve cómo queda el mensaje: cerrado, o con su próximo intento.
 */
export async function attemptDelivery(
  deps: DeliveryDeps,
  message: any,
  endpoint: any,
): Promise<Record<string, unknown>> {
  const now = deps.now ?? Date.now;
  const fetcher = deps.fetcher ?? safeFetch;
  const attempt = message.attempts;
  const started = now();
  let status = 0;
  let error: string | undefined;
  let snippet: string | undefined;
  let outcome: Outcome;
  try {
    const secrets = await deps.secretsOf(endpoint);
    const body = await deps.bodyOf(message);
    const headers = {
      "content-type": "application/json",
      "user-agent": "Zenith-Webhooks/1.0",
      ...(endpoint.headers ?? {}),
      ...(await webhookHeaders(secrets, message.messageId, body, started)),
    };
    const res = await fetcher(
      endpoint.url,
      { method: "POST", headers, body },
      deps.policy,
    );
    status = res.status;
    snippet = await snippetOf(res);
    outcome = classify(status, res.headers.get("retry-after"), now());
    if (outcome.kind !== "success") error = `HTTP ${status}`;
  } catch (e) {
    error = (e as Error).name === "TimeoutError" ? "Timeout" : (e as Error).message;
    outcome = { kind: "retry" };
  }
  const durationMs = now() - started;
  const result = outcome.kind === "success"
    ? "success"
    : outcome.kind === "gone"
    ? "gone"
    : status === 0
    ? "error"
    : "retry";
  deps.metrics?.increment("zenith_webhook_attempts_total", { result });
  deps.metrics?.histogram("zenith_webhook_attempt_duration_ms", durationMs, { result });
  await deps.db.create(ATTEMPT_CLASS, {
    messageId: message.messageId,
    endpointId: endpoint.objectId,
    attempt,
    statusCode: status,
    durationMs,
    ...(error ? { error } : {}),
    ...(snippet ? { response: snippet } : {}),
    at: iso(started),
  }).catch(() => {});

  if (outcome.kind === "success") {
    if (endpoint.exhaustedCount || endpoint.lastError) {
      await deps.db.update(ENDPOINT_CLASS, { objectId: endpoint.objectId }, {
        exhaustedCount: 0,
        lastError: null,
      });
    }
    return {
      status: "succeeded",
      lastStatusCode: status,
      lastError: null,
      deliveredAt: iso(now()),
      nextAttemptAt: null,
    };
  }

  const gone = outcome.kind === "gone";
  let next = gone ? null : nextAttemptAt(attempt, now());
  if (next !== null && outcome.kind === "retry" && outcome.notBeforeMs) {
    next = Math.max(next, outcome.notBeforeMs);
  }
  if (next !== null) {
    return {
      status: "pending",
      lastStatusCode: status,
      lastError: error,
      nextAttemptAt: iso(next),
    };
  }

  deps.metrics?.increment("zenith_webhook_messages_failed_total");
  const exhausted = (endpoint.exhaustedCount ?? 0) + 1;
  const disable = gone || exhausted >= DISABLE_AFTER_EXHAUSTED;
  const reason = gone
    ? "The endpoint answered 410 Gone."
    : `${exhausted} messages in a row failed after every retry.`;
  await deps.db.update(ENDPOINT_CLASS, { objectId: endpoint.objectId }, {
    exhaustedCount: exhausted,
    lastError: error ?? null,
    ...(disable ? { status: "disabled", disabledReason: reason, disabledAt: iso(now()) } : {}),
  });
  if (disable) {
    deps.metrics?.increment("zenith_webhook_endpoints_disabled_total");
    console.warn(
      `[webhooks] endpoint ${endpoint.objectId} (${
        redactUrlForLog(endpoint.url)
      }) disabled: ${reason}`,
    );
    deps.emit?.("webhook.endpoint.disabled", {
      endpointId: endpoint.objectId,
      url: endpoint.url,
      reason,
      owner: endpoint.owner ?? null,
    });
  }
  return { status: "failed", lastStatusCode: status, lastError: error, nextAttemptAt: null };
}

const DELETED = { status: "failed", lastError: "Endpoint deleted.", nextAttemptAt: null };

/**
 * Entrega los mensajes vencidos de los endpoints activos, 20 a la vez por instancia. Los de un endpoint pausado o
 * desactivado esperan sin que se lean en cada vuelta; los de uno borrado los cierra {@link closeOrphans}.
 */
export function deliveryWorker(
  deps: DeliveryDeps & { enabled?: () => boolean; pollMs?: number },
) {
  const { db } = deps;
  return durableWorker<any>({
    db,
    cls: MESSAGE_CLASS,
    name: "webhooks",
    concurrency: 20,
    pollMs: deps.pollMs,
    now: deps.now,
    enabled: deps.enabled,
    where: async () => {
      const active: any[] = await db.find(ENDPOINT_CLASS, { status: "active" });
      return active.length ? { endpointId: { $in: active.map((e) => e.objectId) } } : null;
    },
    run: async (message) => {
      const endpoint = await db.read(ENDPOINT_CLASS, message.endpointId);
      if (!endpoint) return DELETED;
      // Paused meanwhile: the message waits, and this was not an attempt.
      if (endpoint.status !== "active") return { attempts: message.attempts - 1 };
      return await attemptDelivery(deps, message, endpoint);
    },
  });
}

/** Closes the messages that wait for an endpoint that is gone; how many, up to 1000. */
export async function closeOrphans(db: any): Promise<number> {
  const known = (await db.find(ENDPOINT_CLASS, {})).map((e: any) => e.objectId);
  const waiting = await db.find(MESSAGE_CLASS, {
    status: "pending",
    endpointId: { $nin: known },
  }, { limit: 1000 });
  let closed = 0;
  for (const m of waiting) {
    if (await db.read(ENDPOINT_CLASS, m.endpointId)) continue; // made since it was looked up
    const still = { status: "pending", leaseUntil: m.leaseUntil ?? null };
    if (await db.updateIf(MESSAGE_CLASS, m.objectId, still, DELETED)) closed++;
  }
  return closed;
}
