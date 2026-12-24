// A cell that accepts WebSockets. It needs `WebSocketPair`, which workerd has and the local provider
// does not (tests/integration/cells-workerd.test.ts).
export class Echo {
  constructor(ctx) {
    this.ctx = ctx;
  }
  fetch(request) {
    if (request.headers.get("upgrade") !== "websocket") {
      return new Response("expected a WebSocket", { status: 426 });
    }
    const [client, server] = Object.values(new WebSocketPair());
    server.accept();
    server.addEventListener("message", (e) => {
      const n = (this.ctx.storage.kv.get("n") ?? 0) + 1;
      this.ctx.storage.kv.put("n", n);
      server.send(`${e.data}:${n}`);
    });
    server.addEventListener("close", (e) => server.close(e.code));
    return new Response(null, { status: 101, webSocket: client });
  }
}
