/** A local HTTP server that plays a model provider: it records what it receives and answers what the test queues. */
export interface Received {
  path: string;
  headers: Record<string, string>;
  // deno-lint-ignore no-explicit-any
  body: any;
}

export function fakeLlm() {
  const received: Received[] = [];
  const answers: Array<Response | unknown> = [];
  const server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, async (req) => {
    const url = new URL(req.url);
    received.push({
      path: url.pathname + url.search,
      headers: Object.fromEntries(req.headers),
      body: await req.json(),
    });
    const next = answers.shift();
    if (next === undefined) return new Response("no answer queued", { status: 418 });
    return next instanceof Response ? next : Response.json(next);
  });
  return {
    url: `http://127.0.0.1:${server.addr.port}`,
    received,
    /** Queues the next answers: a `Response`, or an object sent as JSON. */
    answer: (...next: Array<Response | unknown>) => void answers.push(...next),
    [Symbol.asyncDispose]: () => server.shutdown(),
  };
}

/** A `text/event-stream` answer, cut into chunks that do not match its events. */
export function sse(events: Array<{ event?: string; data: unknown }>): Response {
  const text = events.map((e) =>
    `${e.event ? `event: ${e.event}\n` : ""}data: ${
      typeof e.data === "string" ? e.data : JSON.stringify(e.data)
    }\n\n`
  ).join("");
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += 37) c.enqueue(bytes.slice(i, i + 37));
      c.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}
