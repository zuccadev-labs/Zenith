/**
 * @module @zenith/adapters/events/kafka
 *
 * A Kafka client (Apache Kafka, Redpanda or any broker that speaks its protocol) over `@platformatic/kafka`. The
 * event log sends the engine's events with it and reads the topics the project names (traits/events).
 */
import { Consumer, Producer, stringDeserializers, stringSerializers } from "@platformatic/kafka";

/** How to reach the brokers. */
export interface KafkaConnection {
  /** `host:port` of one or more brokers. */
  readonly brokers: readonly string[];
  /** Shown in the brokers' logs and quotas. */
  readonly clientId: string;
  /** TLS to the brokers; `ca` for a private authority (PEM). */
  readonly tls?: boolean | { readonly ca: string };
  readonly sasl?: {
    readonly mechanism: "PLAIN" | "SCRAM-SHA-256" | "SCRAM-SHA-512";
    readonly username: string;
    readonly password: string;
  };
}

/** A message read from a topic. */
export interface KafkaMessage {
  readonly topic: string;
  readonly partition: number;
  /** Position in the partition, as text: it may not fit in a number. */
  readonly offset: string;
  readonly key?: string;
  readonly value: string;
  readonly headers: Record<string, string>;
}

export interface KafkaAdapter {
  /** Resolves when every in-sync replica of the brokers has the message, and throws otherwise. */
  publish(
    topic: string,
    message: { key?: string; value: string; headers?: Record<string, string> },
  ): Promise<void>;
  /**
   * Reads topics as a member of `groupId`, from where the group left off, or from the start the first time. A message
   * is committed when `handler` resolves; if it throws, the same one is tried again. It reconnects by itself.
   */
  consume(
    topics: readonly string[],
    groupId: string,
    handler: (message: KafkaMessage) => Promise<void>,
  ): void;
  close(): Promise<void>;
}

const RETRY_MS = 5000;

/** The first cause with something to say: the library wraps the socket's error several times. */
function reason(e: unknown): string {
  const err = e as { message?: string; errors?: unknown[]; cause?: unknown };
  const inner = err?.errors?.[0] ?? err?.cause;
  return inner ? reason(inner) : err?.message ?? String(e);
}

export function createKafkaAdapter(connection: KafkaConnection): KafkaAdapter {
  const { brokers, clientId, tls, sasl } = connection;
  const base = {
    clientId,
    bootstrapBrokers: [...brokers],
    connectTimeout: 5000,
    timeout: 10_000,
    retries: 1,
    ...(tls ? { tls: tls === true ? {} : { ca: tls.ca } } : {}),
    ...(sasl ? { sasl } : {}),
  };
  const stop = new AbortController();
  const loops: Promise<void>[] = [];
  let producer: Producer<string, string, string, string> | undefined;

  const pause = (ms: number) =>
    new Promise<void>((done) => {
      const end = () => {
        clearTimeout(timer);
        stop.signal.removeEventListener("abort", end);
        done();
      };
      const timer = setTimeout(end, ms);
      stop.signal.addEventListener("abort", end);
      if (stop.signal.aborted) end();
    });

  return {
    async publish(topic, message) {
      if (stop.signal.aborted) throw new Error("Kafka: the connection is closed.");
      producer ??= new Producer({
        ...base,
        serializers: stringSerializers,
        acks: -1,
        // The broker decides whether a topic may be created (auto.create.topics.enable).
        autocreateTopics: true,
      });
      try {
        await producer.send({ messages: [{ topic, ...message }] });
      } catch (e) {
        throw new Error(`Kafka: ${reason(e)}`);
      }
    },

    consume(topics, groupId, handler) {
      const run = async () => {
        while (!stop.signal.aborted) {
          const consumer = new Consumer({
            ...base,
            groupId,
            deserializers: stringDeserializers,
          });
          // Closing it ends the loop below, wherever it waits.
          const close = () => void consumer.close(true).catch(() => {});
          stop.signal.addEventListener("abort", close);
          try {
            const stream = await consumer.consume({
              topics: [...topics],
              autocommit: false,
              mode: "committed",
              fallbackMode: "earliest",
            });
            for await (const m of stream) {
              const message: KafkaMessage = {
                topic: m.topic,
                partition: m.partition,
                offset: String(m.offset),
                ...(m.key ? { key: m.key } : {}),
                value: m.value ?? "",
                headers: Object.fromEntries(m.headers ?? []),
              };
              while (!stop.signal.aborted) {
                try {
                  await handler(message);
                  await m.commit();
                  break;
                } catch (e) {
                  console.warn(
                    `[Kafka] ${m.topic}/${m.partition}@${m.offset} will be tried again: ${
                      reason(e)
                    }`,
                  );
                  await pause(RETRY_MS);
                }
              }
              if (stop.signal.aborted) break;
            }
          } catch (e) {
            if (!stop.signal.aborted) {
              console.warn(`[Kafka] reading ${topics.join(", ")}: ${reason(e)}. Reconnecting.`);
            }
          } finally {
            stop.signal.removeEventListener("abort", close);
            await consumer.close(true).catch(() => {});
          }
          await pause(RETRY_MS);
        }
      };
      loops.push(run());
    },

    async close() {
      stop.abort();
      await Promise.all(loops);
      await producer?.close(true).catch(() => {});
    },
  };
}
