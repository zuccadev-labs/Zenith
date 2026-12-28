/**
 * @module @zenith/traits/cells/stream
 *
 * `env.AI.stream`: a model's reply, chunk by chunk, to a cell of either provider.
 *
 * The cell gets a `ReadableStream` ({@linkcode cellStream}), so it can iterate it or pipe it to a response, and nothing
 * is asked of the model before the cell reads. {@linkcode boundedEvents} limits it, in Zenith, the same for both: on
 * `local` the cell reads those events directly, and on workerd through the answer of `POST /zen/cells/bindings`, one
 * JSON value per line ({@linkcode eventLines} writes them, {@linkcode cellLines} reads them there).
 */
import {
  cellDecode,
  cellEncode,
  type CellErrorInfo,
  cellErrorInfo,
  cellErrorOf,
  cellFailure,
} from "./portable.ts";
import { GRANT_TTL_MS } from "./grant.ts";
import { CellError } from "./types.ts";

/** How long a stream may take, with what the cell takes to read it: no longer than the identity it was opened with. */
export const STREAM_MS = GRANT_TTL_MS;
/** The most a stream may carry, counted as the text of its events in JSON. */
export const STREAM_CHARS = 8 * 1024 * 1024;

/** What the header of the lines says they are. */
export const LINES_TYPE = "application/x-ndjson";

/** `open`'s events as a stream that asks for the next one when it is read. Cancelling it aborts `signal`. */
export function cellStream(
  open: (signal: AbortSignal) => AsyncGenerator<unknown>,
): ReadableStream<unknown> {
  const off = new AbortController();
  let events: AsyncGenerator<unknown> | undefined;
  return new ReadableStream<unknown>({
    async pull(c) {
      events ??= open(off.signal);
      const { value, done } = await events.next();
      done ? c.close() : c.enqueue(value);
    },
    cancel: () => off.abort(),
  }, { highWaterMark: 0 });
}

/** The values of the lines {@linkcode eventLines} wrote. An answer that ends without its last line was cut. */
export async function* cellLines(body: ReadableStream<Uint8Array>): AsyncGenerator<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read().catch((e) => {
        throw cellFailure("remote", `the stream was cut: ${e?.message ?? e}`);
      });
      if (done) throw cellFailure("remote", "the stream was cut before its end");
      text += decoder.decode(value, { stream: true });
      const lines = text.split("\n");
      text = lines.pop()!;
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.end) return;
        if (event.error) throw cellErrorOf(event.error);
        yield cellDecode(event.value);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/**
 * The events of `open`, within the limits of a stream. A failure before the first one is the call's own, as in the other
 * calls; after it, a `CellError`. Whatever ends it early (`signal`, a limit, the reader) aborts the model's call.
 */
export async function* boundedEvents(
  open: (signal: AbortSignal) => AsyncGenerator<unknown>,
  signal: AbortSignal | undefined,
  { ms = STREAM_MS, chars = STREAM_CHARS } = {},
): AsyncGenerator<unknown> {
  const off = new AbortController();
  const ended = Promise.withResolvers<never>();
  ended.promise.catch(() => {});
  const end = (e: CellError) => {
    clearTimeout(timer);
    ended.reject(e);
    off.abort();
  };
  const stop = () => end(new CellError("closed", "the stream was cancelled"));
  const timer = setTimeout(
    () => end(new CellError("timeout", `the stream took more than ${ms / 1000} s`)),
    ms,
  );
  signal?.addEventListener("abort", stop);
  let left = chars;
  let started = false;
  try {
    if (signal?.aborted) stop();
    const events = open(off.signal);
    while (true) {
      // Not only the model's: it can be silent when the stream has to end.
      const { value, done } = await Promise.race([ended.promise, events.next()]);
      if (done) return;
      left -= JSON.stringify(value).length;
      if (left < 0) {
        throw new CellError("capacity", `the stream has more than ${chars} characters`);
      }
      yield value;
      started = true;
    }
  } catch (e) {
    if (!started || e instanceof CellError) throw e;
    throw new CellError("remote", `the model's stream failed: ${cellErrorInfo(e).message}`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    off.abort();
  }
}

/** The answer that carries `events` to a cell on workerd. A failure before the first event is thrown here. */
export async function eventLines(
  events: AsyncGenerator<unknown>,
  cancel: () => void,
  errorOf: (e: unknown) => CellErrorInfo,
): Promise<Response> {
  const encoder = new TextEncoder();
  const line = (v: unknown) => encoder.encode(JSON.stringify(v) + "\n");
  let next: IteratorResult<unknown> | undefined = await events.next();
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      try {
        const { value, done } = next ?? await events.next();
        next = undefined;
        c.enqueue(line(done ? { end: true } : { value: cellEncode(value) }));
        if (done) c.close();
      } catch (e) {
        c.enqueue(line({ error: errorOf(e) }));
        c.close();
      }
    },
    cancel,
  }, { highWaterMark: 0 });
  return new Response(body, {
    headers: { "content-type": LINES_TYPE, "cache-control": "no-store, no-transform" },
  });
}

/** The functions of this file that run in the workerd project, as JavaScript. */
export const STREAM_SOURCE: string = [cellStream, cellLines].map(String).join("\n");
