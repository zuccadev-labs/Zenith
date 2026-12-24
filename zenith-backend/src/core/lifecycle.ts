/**
 * @module @zenith/core/lifecycle
 *
 * Arranque del trabajo en segundo plano. Una capacidad que trabaja fuera de las peticiones (la entrega
 * de webhooks, por ejemplo) expone `startBackground()`. `createZenithApp` la llama una sola vez, con
 * la base de datos ya conectada. Componer el motor sin servidor (OpenAPI, pruebas) no arranca nada.
 */

export interface Background {
  startBackground(): void | Promise<void>;
  stopBackground?(): void | Promise<void>;
}

/** Una capacidad con conexiones propias, que se cierran cuando ya no queda trabajo que las use. */
export interface Connections {
  closeConnections(): Promise<void>;
}

const hasConnections = (v: unknown): v is Connections =>
  typeof v === "object" && v !== null && typeof (v as Connections).closeConnections === "function";

const hasBackground = (v: unknown): v is Background =>
  typeof v === "object" && v !== null && typeof (v as Background).startBackground === "function";

/**
 * Llama a `startBackground()` de cada capacidad que lo tenga, una vez por objeto: un trait puede
 * publicar el mismo objeto con dos nombres. Devuelve cuántos arrancó. Un fallo se avisa y no detiene
 * a los demás.
 */
export function startBackground(
  capabilities: Record<string, unknown>,
  warn: (m: string) => void = console.warn,
): number {
  const started = new Set<unknown>();
  for (const [name, value] of Object.entries(capabilities)) {
    if (!hasBackground(value) || started.has(value)) continue;
    started.add(value);
    Promise.resolve()
      .then(() => value.startBackground())
      .catch((e) =>
        warn(`[lifecycle] ${name}: background work failed to start: ${(e as Error).message}`)
      );
  }
  return started.size;
}

/**
 * Llama a `stopBackground()` de cada capacidad que lo tenga, una vez por objeto, y espera a todas (el
 * envío a Loki y a remote_write hace un último flush). Un fallo se avisa; ninguna espera más de
 * `timeoutMs`, para que el proceso termine aunque un destino no responda. Después cierra las conexiones de las
 * capacidades con `closeConnections()`: el último trabajo todavía las usa. Devuelve cuántos trabajos paró.
 */
export async function stopBackground(
  capabilities: Record<string, unknown>,
  options: { timeoutMs?: number; warn?: (m: string) => void } = {},
): Promise<number> {
  const warn = options.warn ?? console.warn;
  const bounded = (name: string, stop: () => void | Promise<void>) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      Promise.resolve().then(stop),
      new Promise<void>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`did not stop within ${options.timeoutMs ?? 5000} ms`)),
          options.timeoutMs ?? 5000,
        );
      }),
    ]).then(() => {}, (e) => warn(`[lifecycle] ${name}: ${(e as Error).message}`))
      .finally(() => clearTimeout(timer));
  };
  const stopped = new Set<unknown>();
  const work: Promise<void>[] = [];
  for (const [name, value] of Object.entries(capabilities)) {
    if (!hasBackground(value) || stopped.has(value) || typeof value.stopBackground !== "function") {
      continue;
    }
    stopped.add(value);
    work.push(bounded(name, () => value.stopBackground!()));
  }
  await Promise.all(work);
  const closed = new Set<unknown>();
  await Promise.all(
    Object.entries(capabilities).map(([name, value]) => {
      if (!hasConnections(value) || closed.has(value)) return;
      closed.add(value);
      return bounded(name, () => value.closeConnections());
    }),
  );
  return stopped.size;
}
