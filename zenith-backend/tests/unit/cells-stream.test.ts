/** The stream of `env.AI.stream` (traits/cells/stream.ts): its limits, and what holds a cell while it reads. */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { createCellsApi } from "../../src/traits/cells/api.ts";
import { boundedEvents } from "../../src/traits/cells/stream.ts";
import type { CellEnv, DurableObjectState } from "../../src/traits/cells/types.ts";
import { WorkerdCellsClient } from "../../src/traits/cells/workerd.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

Deno.test("cells stream: one that takes too long ends, with the model silent, and its call is aborted", async () => {
  let aborted = false;
  const events = boundedEvents(
    async function* (signal) {
      signal.addEventListener("abort", () => void (aborted = true));
      yield { type: "text", text: "a" };
      await new Promise(() => {});
    },
    undefined,
    { ms: 50 },
  );
  assertEquals((await events.next()).value, { type: "text", text: "a" });
  const e = await assertRejects(() => events.next(), Error, "more than 0.05 s");
  assertEquals([(e as { code?: string }).code, aborted], ["timeout", true]);
});

class Reader {
  constructor(private ctx: DurableObjectState, private env: CellEnv) {}
  fetch() {
    // deno-lint-ignore no-explicit-any
    const events = (this.env.AI as any).stream("hi") as ReadableStream<{ text: string }>;
    const text = new TransformStream<{ text: string }, Uint8Array>({
      transform: (e, c) => c.enqueue(new TextEncoder().encode(e.text)),
      flush: () => this.ctx.storage.put("said", "all"),
    });
    return new Response(events.pipeThrough(text));
  }
  said() {
    return this.ctx.storage.get("said");
  }
}

Deno.test("cells stream: a local cell does not hibernate while the response it gave is read", async () => {
  const dir = await Deno.makeTempDir({ prefix: "zenith-cells-stream-" });
  const go = Promise.withResolvers<void>();
  const ai = {
    async *stream() {
      yield { text: "a" };
      await go.promise;
      yield { text: "b" };
    },
  };
  // deno-lint-ignore no-explicit-any
  const cells = createCellsApi({}, { ai: () => ai as any });
  try {
    cells.configure({ appId: "s", dir, hibernateAfterMs: 0, grants: { Reader: ["ai"] } });
    // deno-lint-ignore no-explicit-any
    const cell = cells.define("Reader", Reader).getByName("r") as any;
    const reader = (await cell.fetch("http://c/")).body.getReader();
    await reader.read();
    await sleep(20);
    assertEquals(cells.local()!.hibernateIdle(0), 0);
    go.resolve();
    await reader.read();
    assert((await reader.read()).done);
    assertEquals(await cell.said(), "all");
    await sleep(20);
    assertEquals(cells.local()!.hibernateIdle(0), 1);
  } finally {
    await cells.close();
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("workerd client: the time limit of a fetch is for the start of its answer, not for its body", async () => {
  const server = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen() {} }, async (req) => {
    if (req.url.endsWith("/late")) await sleep(400);
    return new Response(ReadableStream.from((async function* () {
      yield new Uint8Array([97]);
      await sleep(400);
      yield new Uint8Array([98]);
    })()));
  });
  const url = `http://127.0.0.1:${server.addr.port}`;
  const cell = new WorkerdCellsClient({ url, token: "t", timeoutMs: 200 }).namespace("A")
    .getByName("x");
  assertEquals(await (await cell.fetch("http://c/")).text(), "ab");
  await assertRejects(() => cell.fetch("http://c/late"), Error, "did not answer within 200 ms");
  await server.shutdown();
});
