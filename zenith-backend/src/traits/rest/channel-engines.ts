/**
 * syncbin's engines for the mail and calendar channels (`channelEngines`): their libraries do what Zenith's own adapters
 * do. A call holds one of Deno's blocking threads until the server at the other side answers, so only a few run at once.
 */
import { type Feature, openFeature } from "@zuccadev-labs/syncbin-ffi";

/** One engine. */
export interface ChannelEngineConfig {
  /** Folder of its library (default `$SYNCBIN_LIB_DIR`, then `$ZUTOOL_LIB_DIR`). */
  readonly libDir?: string;
  /** PEM of a CA to trust besides the usual ones, for servers of your own. */
  readonly ca?: string;
}

/** `channelEngines`: the channels served by an engine instead of by Zenith's own adapter. */
export interface ChannelEnginesConfig {
  /** engine-mail 0.1.0 or later, for `imap`, and `gmail` and `outlook` over IMAP. */
  readonly mail?: boolean | ChannelEngineConfig;
  /** engine-calendar 0.3.0 or later, for `caldav`, and `google` over CalDAV. */
  readonly calendar?: boolean | ChannelEngineConfig;
}

export type ChannelEngine = Pick<Feature, "callAsync">;

/** Deno has 32 blocking threads, shared with files, DNS and engine-llm. The rest wait for their turn. */
const MAX_AT_ONCE = 8;
const running = new Set<Promise<unknown>>();

/**
 * Calls `op`, and stops waiting when `signal` ends. The engine cannot be stopped: the call goes on to its own
 * `timeoutSeconds` and holds its place until then.
 */
export async function callEngine<T>(
  engine: ChannelEngine,
  op: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  while (running.size >= MAX_AT_ONCE) {
    await Promise.race(running);
    signal?.throwIfAborted();
  }
  signal?.throwIfAborted();
  const answer = engine.callAsync<T>(op, args);
  const place: Promise<unknown> = answer.then(() => {}, () => {}).finally(() =>
    running.delete(place)
  );
  running.add(place);
  if (!signal) return await answer;
  const { promise, reject } = Promise.withResolvers<never>();
  const stop = () => reject(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([answer, promise]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** The stable word an engine's error starts with, or "". The rest of its text is for the log. */
export const engineCode = (e: unknown): string =>
  /^([a-z_]+):/.exec(e instanceof Error ? e.message : String(e))?.[1] ?? "";

/** Opens the library; the boot stops when it is not there. */
export function openChannelEngine(id: string, config: ChannelEngineConfig): Feature {
  try {
    return openFeature(id, config.libDir ? { dir: config.libDir } : {});
  } catch (e) {
    throw new Error(
      `channelEngines.${id}: its library could not be opened. ${(e as Error).message}`,
    );
  }
}
