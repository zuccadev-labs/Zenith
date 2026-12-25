/**
 * @module @zenith/core/outbox
 *
 * Trabajo pendiente en la base de datos que varias instancias se reparten sin duplicarlo. Lo usan la
 * cola de trabajos (`queue/job.queue.trait.ts`) y la entrega de webhooks (`webhooks/webhook.delivery.ts`).
 *
 * Cada registro tiene `status: "pending"`, `attempts`, `nextAttemptAt` y `leaseUntil`; uno pendiente sin
 * `nextAttemptAt` no se reclama nunca. Una instancia lo
 * **reclama** con `updateIf`, poniendo como condición los valores que leyó de `attempts`, `status` y
 * `leaseUntil`, y fija una concesión (`leaseUntil` = ahora + `leaseMs`). Si otra instancia lo tomó antes,
 * la condición ya no se cumple y lo omite. Si la instancia que lo tenía se cae sin terminar, al vencer la
 * concesión otra lo vuelve a reclamar: el trabajo no se pierde. Por eso el procesamiento es
 * *al menos una vez*, y quien lo consume debe ser idempotente (los webhooks llevan `webhook-id` para eso).
 */

export interface OutboxRecord {
  objectId: string;
  status: string;
  attempts?: number;
  nextAttemptAt?: string | null;
  leaseUntil?: string | null;
}

export interface ClaimOptions<T extends OutboxRecord> {
  /** Ahora, en ms (inyectable en pruebas). */
  readonly now: number;
  /** Cuántos reclamar como mucho. */
  readonly limit: number;
  /** Duración de la concesión: tiempo máximo que una instancia puede tardar antes de que otra lo retome. */
  readonly leaseMs: number;
  /** Filtro extra para la consulta (por ejemplo, `{ type }`). */
  readonly where?: Record<string, unknown>;
  /** Los `status` de lo que queda por hacer. Por defecto, solo `pending`. */
  readonly statuses?: readonly string[];
  /** Orden entre los vencidos, como en `db.find`. Por defecto `nextAttemptAt`: el que vence antes. */
  readonly order?: string;
  /** Última comprobación antes de reclamar (por ejemplo, que el endpoint no esté pausado). */
  readonly accept?: (record: T) => boolean | Promise<boolean>;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** Si un registro pendiente toca ya y nadie lo tiene. */
export function isDue(
  r: OutboxRecord,
  now: number,
  statuses: readonly string[] = ["pending"],
): boolean {
  return statuses.includes(r.status) &&
    (!r.nextAttemptAt || Date.parse(r.nextAttemptAt) <= now) &&
    (!r.leaseUntil || Date.parse(r.leaseUntil) <= now);
}

/** Si una instancia lo tiene ahora mismo. */
export const isLeased = (r: OutboxRecord, now: number): boolean =>
  !!r.leaseUntil && Date.parse(r.leaseUntil) > now;

/** Registros por lectura de `scan`. */
const PAGE = 200;

/**
 * Las filas de `cls` que cumplen `where`, en el orden de `order`, leídas por páginas: quien las recorre para cuando
 * tiene bastantes, sin traer el resto. La base salta las anteriores en cada página: para recorrer una clase entera, pide
 * páginas grandes.
 */
export async function* scan<T>(
  db: any,
  cls: string,
  where: Record<string, unknown>,
  order: string,
  page: number = PAGE,
): AsyncGenerator<T> {
  for (let skip = 0;; skip += page) {
    const rows = (await db.find(cls, where, { order, limit: page, skip })) as T[];
    yield* rows;
    if (rows.length < page) return;
  }
}

/**
 * Reclama hasta `limit` registros vencidos de `cls`. Devuelve los que esta instancia ganó, con la
 * concesión ya puesta: el llamador los procesa y después los cierra o los reprograma (dejando
 * `leaseUntil: null`). La base filtra y ordena los vencidos: con un índice que empiece por `status`, cada vuelta
 * cuesta lo mismo haya cien pendientes o un millón.
 */
export async function claimDue<T extends OutboxRecord>(
  db: any,
  cls: string,
  opts: ClaimOptions<T>,
): Promise<T[]> {
  const statuses = opts.statuses ?? ["pending"];
  const where = {
    ...(opts.where ?? {}),
    status: statuses.length === 1 ? statuses[0] : { $in: statuses },
    nextAttemptAt: { $lte: iso(opts.now) },
  };
  const claimed: T[] = [];
  for await (const r of scan<T>(db, cls, where, opts.order ?? "nextAttemptAt")) {
    if (claimed.length >= opts.limit) break;
    if (!isDue(r, opts.now, statuses)) continue;
    if (opts.accept && !(await opts.accept(r))) continue;
    const won = await db.updateIf(cls, r.objectId, {
      attempts: r.attempts ?? 0,
      status: r.status,
      leaseUntil: r.leaseUntil ?? null,
    }, {
      leaseUntil: iso(opts.now + opts.leaseMs),
    });
    if (won) claimed.push({ ...r, ...won });
    if (claimed.length >= opts.limit) break;
  }
  return claimed;
}
