/**
 * Real WebSockets for the LiveQuery and media room tests: a client that queues what it receives, so a test can
 * wait for the next message (or for silence).
 */

export interface WsClient {
  ws: WebSocket;
  send(msg: unknown): void;
  /** The next message, or throws after `ms`. */
  next(ms?: number): Promise<any>;
  /** The next message whose `op` or `type` is `kind`, skipping others. */
  nextOf(kind: string, ms?: number): Promise<any>;
  /** Resolves true if nothing arrives within `ms`. */
  silent(ms?: number): Promise<boolean>;
  /** How it was closed, or throws after 20 s: a server that does not close it fails the test instead of hanging it. */
  readonly closed: Promise<CloseEvent>;
  close(): Promise<void>;
}

export async function wsClient(
  url: string,
  headers?: Record<string, string>,
): Promise<WsClient> {
  const ws = headers ? new WebSocket(url, { headers }) : new WebSocket(url);
  const inbox: any[] = [];
  const waiters: Array<(m: any) => void> = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    const w = waiters.shift();
    if (w) w(m);
    else inbox.push(m);
  };
  const closed = new Promise<CloseEvent>((r) => ws.addEventListener("close", (e) => r(e)));
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error(`cannot open ${url}`));
  });
  const next = (ms = 2000) =>
    inbox.length ? Promise.resolve(inbox.shift()) : new Promise<any>((resolve, reject) => {
      const t = setTimeout(() => {
        const i = waiters.indexOf(done);
        if (i >= 0) waiters.splice(i, 1);
        reject(new Error(`no message within ${ms} ms`));
      }, ms);
      const done = (m: any) => {
        clearTimeout(t);
        resolve(m);
      };
      waiters.push(done);
    });
  return {
    ws,
    send: (msg) => ws.send(JSON.stringify(msg)),
    next,
    async nextOf(kind, ms = 2000) {
      for (;;) {
        const m = await next(ms);
        if (m.op === kind || m.type === kind) return m;
      }
    },
    async silent(ms = 300) {
      try {
        await next(ms);
        return false;
      } catch {
        return true;
      }
    },
    get closed() {
      let t: ReturnType<typeof setTimeout>;
      const late = new Promise<never>((_, reject) => {
        t = setTimeout(() => reject(new Error("the server did not close it in 20 s")), 20_000);
      });
      return Promise.race([closed, late]).finally(() => clearTimeout(t));
    },
    async close() {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
      await closed;
    },
  };
}

/** Serves `handler` on a free port of 127.0.0.1. */
export function serve(
  handler: (req: Request, info: Deno.ServeHandlerInfo) => Response | Promise<Response>,
) {
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, handler);
  const port = (server.addr as Deno.NetAddr).port;
  return { server, port, url: (path: string) => `ws://127.0.0.1:${port}${path}` };
}
