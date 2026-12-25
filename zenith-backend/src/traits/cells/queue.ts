/**
 * @module @zenith/traits/cells/queue
 *
 * Queue bindings (Cloudflare's `Queue` producer and `queue()` consumer) over Zenith's durable job queue
 * (`ZenithJobQueue`, `_Job` in the database): `send()` enqueues a job of type `cells.queue:<name>`, and
 * the consumer receives each job as a batch of one message. A message that is not acked (the consumer
 * throws or calls `retry()`) goes back to the job queue with its exponential backoff and, after
 * `maxAttempts`, to its dead-letter state (`failed`).
 *
 * Differences from Cloudflare: batches have one message (`max_batch_size: 1`), `attempts` is not known
 * to the consumer (always 1), and `contentType` other than JSON-compatible values is not supported.
 *
 * A message remembers the customer it was sent for: its consumer runs as the server in that customer's context.
 */
import { zenithContext } from "../../core/context.ts";
import { cellDecode, cellEncode } from "./portable.ts";

/** Options of `send()`. */
export interface QueueSendOptions {
  /** Delay before the message is delivered. */
  delaySeconds?: number;
}

/** `env.MY_QUEUE`: the producer side. */
export interface Queue<Body = unknown> {
  /** Sends one message. */
  send(body: Body, options?: QueueSendOptions): Promise<void>;
  /** Sends several messages. */
  sendBatch(
    messages: Iterable<{ body: Body; delaySeconds?: number }>,
    options?: QueueSendOptions,
  ): Promise<void>;
}

/** One delivered message. */
export interface QueueMessage<Body = unknown> {
  /** Job id. */
  readonly id: string;
  /** When it was sent. */
  readonly timestamp: Date;
  /** The body as sent. */
  readonly body: Body;
  /** Delivery attempts (always 1 on this binding). */
  readonly attempts: number;
  /** The customer it was sent for, if any. */
  readonly tenantId?: string;
  /** Marks it as processed. */
  ack(): void;
  /** Asks for a later redelivery. */
  retry(options?: { delaySeconds?: number }): void;
}

/** What a consumer receives. */
export interface MessageBatch<Body = unknown> {
  /** The queue name. */
  readonly queue: string;
  /** The messages (one on this binding). */
  readonly messages: readonly QueueMessage<Body>[];
  /** Acks every message. */
  ackAll(): void;
  /** Retries every message. */
  retryAll(options?: { delaySeconds?: number }): void;
}

/** A consumer: `queue(batch, env)` of a Worker. */
export type QueueConsumer<Body = unknown> = (
  batch: MessageBatch<Body>,
  env: Record<string, unknown>,
) => void | Promise<void>;

/** The part of the `queue` capability (ZenithJobQueue) a binding uses. */
export interface JobQueueLike {
  /** Enqueues a job. */
  enqueue(
    type: string,
    data: unknown,
    opts?: { delayMs?: number; idempotencyKey?: string },
  ): Promise<unknown>;
  /** Registers who processes a job type. */
  registerWorker(type: string, handler: (data: any) => unknown | Promise<unknown>): unknown;
}

/** The job type of queue `name`. */
export const queueJobType = (name: string): string => `cells.queue:${name}`;

/**
 * Enqueues messages for the customer whose work is running. With `once`, the same call made again enqueues nothing
 * new.
 */
export async function sendToQueue(
  jobs: JobQueueLike,
  name: string,
  messages: ReadonlyArray<{ body: unknown; delaySeconds?: number }>,
  once?: string,
): Promise<void> {
  const type = queueJobType(name);
  const tenantId = zenithContext.getStore()?.tenantId;
  // All of them first: a body that cannot be stored fails here, not in the consumer, and sends none.
  const bodies = messages.map((m) => cellEncode(m.body));
  for (const [i, body] of bodies.entries()) {
    const { delaySeconds } = messages[i];
    await jobs.enqueue(type, { body, sentAt: Date.now(), ...(tenantId ? { tenantId } : {}) }, {
      delayMs: delaySeconds ? Math.max(0, delaySeconds * 1000) : undefined,
      ...(once ? { idempotencyKey: `${once}:${i}` } : {}),
    });
  }
}

/** The producer binding of queue `name`. */
export function queueBinding<Body = unknown>(jobs: JobQueueLike, name: string): Queue<Body> {
  return {
    send: (body, options) =>
      sendToQueue(jobs, name, [{ body, delaySeconds: options?.delaySeconds }]),
    sendBatch: (messages, options) =>
      sendToQueue(
        jobs,
        name,
        Array.from(messages, (m) => ({
          body: m.body,
          delaySeconds: m.delaySeconds ?? options?.delaySeconds,
        })),
      ),
  };
}

/** Registers `consumer` for queue `name` on the job queue. */
export function registerQueueConsumer<Body = unknown>(
  jobs: JobQueueLike,
  name: string,
  consumer: QueueConsumer<Body>,
  env: () => Record<string, unknown>,
  appId?: () => string,
): void {
  type Data = { body: Body; sentAt?: number; tenantId?: string };
  jobs.registerWorker(queueJobType(name), async (data: Data) => {
    const tenantId = data?.tenantId;
    const done = { state: "pending" as "pending" | "ack" | "retry" };
    const message: QueueMessage<Body> = {
      id: crypto.randomUUID(),
      timestamp: new Date(data?.sentAt ?? Date.now()),
      body: cellDecode(data?.body) as Body,
      attempts: 1,
      ...(tenantId ? { tenantId } : {}),
      ack: () => {
        if (done.state === "pending") done.state = "ack";
      },
      retry: () => {
        if (done.state === "pending") done.state = "retry";
      },
    };
    const batch: MessageBatch<Body> = {
      queue: name,
      messages: [message],
      ackAll: () => message.ack(),
      retryAll: () => message.retry(),
    };
    const run = async () => await consumer(batch, env());
    await (appId
      ? zenithContext.run(
        { appId: appId(), job: queueJobType(name), ...(tenantId ? { tenantId } : {}) },
        run,
      )
      : run());
    if (done.state === "retry") {
      throw new Error(`queue ${name}: message ${message.id} asked for a retry`);
    }
  });
}
