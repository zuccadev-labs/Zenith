/**
 * The cms piece and LiveQuery over real WebSockets: nobody but the master key subscribes to the stored classes, whatever
 * their CLP says, and writing, publishing or scheduling an entry sends nothing to anyone.
 */
import { assert, assertEquals } from "@std/assert";
import { createLiveQueryServer } from "../../src/traits/realtime/livequery.ts";
import { BOSS, rig, withTypes } from "../unit/_cms_rig.ts";
import { serve, wsClient } from "./_ws.ts";

Deno.test("cms and LiveQuery: the stored classes are closed, and their writes are not broadcast", async () => {
  const published: string[] = [];
  const lq = createLiveQueryServer({
    schema: { resolve: async (c) => ({ className: c, clp: { find: { "*": true } } }) },
    authenticate: async () => ({ master: false, user: { objectId: "ana", roles: ["boss"] } }),
    runTrigger: async () => ({ ran: false }),
    log: () => {},
  });
  const srv = serve((req) =>
    lq.handleUpgrade(
      req,
      { appId: "app", ...(req.url.includes("master=1") ? { masterKey: true } : {}) } as any,
    )
  );
  const connect = async (query: string, sessionToken?: string) => {
    const c = await wsClient(srv.url(`/livequery?appId=app${query}`));
    c.send({ op: "connect", applicationId: "app", ...(sessionToken ? { sessionToken } : {}) });
    await c.nextOf("connected");
    return c;
  };
  const clients = [await connect(""), await connect("", "t"), await connect("&master=1")];
  try {
    const r = await withTypes(await rig());
    const publish = lq.publish.bind(lq);
    r.traits.liveQuery = r.traits.livequery = {
      ...lq,
      publish: (...a: Parameters<typeof publish>) => {
        published.push(a[1]);
        return publish(...a);
      },
    };
    let requestId = 0;
    for (const c of clients.slice(0, 2)) {
      for (const className of ["_CmsEntry", "_CmsVersion", "_CmsType"]) {
        c.send({ op: "subscribe", requestId: ++requestId, query: { className, where: {} } });
        const m = await c.next();
        assertEquals([m.op, m.code], ["error", c === clients[0] ? 209 : 119], className);
      }
    }
    const m = clients[2];
    m.send({ op: "subscribe", requestId: 99, query: { className: "_CmsEntry", where: {} } });
    assertEquals((await m.next()).op, "subscribed");

    const id = await r.make("post", { title: { es: "Hola" } });
    await r.call(BOSS, "PUT", `/zen/cms/entries/${id}`, { fields: { views: 1 } });
    await r.call(BOSS, "POST", `/zen/cms/entries/${id}/unpublish`);
    await r.cms.settle();
    for (const c of clients) assert(await c.silent());
    assertEquals(published, []);
  } finally {
    await Promise.all(clients.map((c) => c.close()));
    lq.closeAll();
    await srv.server.shutdown();
  }
});
