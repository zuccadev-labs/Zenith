// A cell that uses everything `cells.grants` gives. The same file runs on the local provider and on workerd
// (tests/integration/cells-parity.test.ts).
export class Bound {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.first = "nobody";
    if (ctx.id.name?.startsWith("warm")) {
      ctx.blockConcurrencyWhile(async () => {
        this.first = await env.FUNCTIONS.run("whoami");
      });
    }
  }
  keys() {
    return Object.keys(this.env).filter((k) => !k.startsWith("_")).sort();
  }
  started() {
    return this.first;
  }
  async use(binding, method, ...args) {
    return await this.env[binding][method](...args);
  }
  // How an error of Zenith looks inside the cell.
  async tryUse(binding, method, ...args) {
    try {
      return { value: await this.env[binding][method](...args) };
    } catch (e) {
      return { name: e.name, message: e.message, code: e.code, httpStatus: e.httpStatus };
    }
  }
  // The model's chunks: all of them, or up to `most`, and the error that ended them.
  async stream(messages, options, most = Infinity, wait = 0) {
    const got = [];
    try {
      for await (const e of this.env.AI.stream(messages, options)) {
        got.push(e.type === "text" ? e.text : e);
        if (got.length >= most) break;
        if (wait) await new Promise((r) => setTimeout(r, wait));
      }
    } catch (e) {
      return { got, name: e.name, message: e.message, code: e.code, httpStatus: e.httpStatus };
    }
    return { got };
  }
  async whoSlow(ms) {
    await new Promise((r) => setTimeout(r, ms));
    return await this.env.FUNCTIONS.run("whoami");
  }
  echo(value) {
    return value;
  }
  seen(value) {
    return Object.prototype.toString.call(value);
  }
  throws() {
    throw Object.assign(new RangeError("on purpose"), { code: 1234 });
  }
  unclonable() {
    return () => 1;
  }
  _private() {
    return "never";
  }
  async peer(name, ...args) {
    return await this.env.PEER.getByName("p")[name](...args);
  }
  closed() {
    return this.ctx.storage.get("closed");
  }
  said() {
    return this.ctx.storage.get("said");
  }
  async arm(row) {
    await this.ctx.storage.put("row", row);
    await this.ctx.storage.setAlarm(Date.now() + 50);
  }
  async alarm() {
    const row = await this.ctx.storage.get("row");
    const seen = await this.env.DB.count("CellNote", {});
    await this.env.DB.insert("CellNote", {
      ...row,
      seen,
      who: await this.env.FUNCTIONS.run("whoami"),
    });
  }
  async fetch(request) {
    if (new URL(request.url).pathname === "/throws") this.throws();
    if (new URL(request.url).pathname === "/ai") {
      const bytes = new TextEncoder();
      const text = new TransformStream({
        transform: (e, c) => e.type === "text" && c.enqueue(bytes.encode(e.text)),
        // The cell is still there when the reply ends.
        flush: () => this.ctx.storage.put("said", "all"),
      });
      return new Response(this.env.AI.stream("hi").pipeThrough(text));
    }
    if (request.headers.get("upgrade") !== "websocket") {
      return new Response("no socket", { status: 426 });
    }
    if (new URL(request.url).pathname === "/no") return new Response("not you", { status: 403 });
    const { response, socket } = this.ctx.upgradeWebSocket(request);
    socket.send("hello");
    // What a cell still can do when its socket is closed.
    socket.addEventListener("close", async (e) => {
      const env = await this.tryUse("FUNCTIONS", "run", "whoami");
      await this.ctx.storage.put("closed", { code: e.code, reason: e.reason, env });
    });
    socket.addEventListener("message", async (e) => {
      if (typeof e.data !== "string") return socket.send(e.data);
      if (e.data === "ai") {
        for await (const { type, text } of this.env.AI.stream("hi")) {
          socket.send(type === "text" ? text : "done");
        }
        return;
      }
      if (e.data === "bye") return socket.close(4001, "bye");
      const { value, code } = await this.tryUse("FUNCTIONS", "run", "whoami");
      socket.send(`${e.data} from ${value ?? code}`);
    });
    return response;
  }
}

// The same code with other grants.
export class Server extends Bound {}
export class Peer extends Bound {}
