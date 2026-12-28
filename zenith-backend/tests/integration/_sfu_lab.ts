/**
 * Two complete Zeniths with one database, one engine-auth and one LiveKit, for the tests of large calls. LiveKit runs
 * apart (see .github/workflows/ci.yml) with `room.auto_create: false` and its webhooks sent to
 * `http://127.0.0.1:$ZENITH_TEST_LIVEKIT_HOOKS/`; here each delivery goes to one of the two, in turns.
 *
 * Needs ZENITH_TEST_MONGO, ENGINE_AUTH_BIN, ZUTOOL_LIB_DIR, ZENITH_TEST_LIVEKIT (ws://127.0.0.1:7880),
 * ZENITH_TEST_LIVEKIT_KEY, ZENITH_TEST_LIVEKIT_SECRET and ZENITH_TEST_LIVEKIT_HOOKS (a free port). Recording also needs
 * LiveKit's Egress on the same Redis, and ZENITH_TEST_S3 and ZENITH_TEST_S3_KEY: an S3 server with a bucket `calls`,
 * whose key and secret are the same.
 */
// deno-lint-ignore-file no-explicit-any
import { MongoClient } from "mongodb";
import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { s3FilesSettings } from "../../src/adapters/storage/s3-content.ts";
import { liveKit } from "../../src/traits/media/sfu-providers.ts";
import { createZenithApp } from "../../src/mod.ts";
import { stopBackground } from "../../src/core/lifecycle.ts";
import { AUD, BIN, EngineAuth, LIB_DIR, PASSWORD } from "./_engine_auth_lab.ts";
import { serve } from "./_ws.ts";

const env = (n: string) => Deno.env.get(n) ?? "";
export const LIVEKIT = {
  url: env("ZENITH_TEST_LIVEKIT"),
  key: env("ZENITH_TEST_LIVEKIT_KEY"),
  secret: env("ZENITH_TEST_LIVEKIT_SECRET"),
  hooks: Number(env("ZENITH_TEST_LIVEKIT_HOOKS")),
};
const S3 = { endpoint: env("ZENITH_TEST_S3"), key: env("ZENITH_TEST_S3_KEY") };
const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
/** Whether what this needs is there. */
export const READY = !!(MONGO && BIN && LIB_DIR && LIVEKIT.url && LIVEKIT.hooks);

export async function sfuLab(config: Record<string, unknown> = {}) {
  const ea = await EngineAuth.start();
  const appId = `sfu${Date.now()}`;
  const master = crypto.randomUUID() + crypto.randomUUID();
  // LiveKit's API goes through here, so that it can be away without stopping it.
  const api = { down: false, calls: 0 };
  const proxy = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    api.calls++;
    if (api.down) return new Response("away", { status: 502 });
    const u = new URL(req.url);
    return await fetch(LIVEKIT.url.replace(/^ws/, "http") + u.pathname, {
      method: req.method,
      headers: {
        authorization: req.headers.get("authorization") ?? "",
        "content-type": "application/json",
      },
      body: await req.arrayBuffer(),
    });
  });
  const apiUrl = `http://127.0.0.1:${proxy.addr.port}`;
  Deno.env.set("ZENITH_WEBHOOKS_ALLOW_HOSTS", apiUrl);
  Deno.env.set("ZENITH_SFU_SECRET", LIVEKIT.secret);
  Deno.env.set("ZENITH_SFU_SECRETS_KEY", "k".repeat(40));
  if (S3.endpoint) {
    Deno.env.set("ZENITH_FILES_S3_ACCESS_KEY_ID", S3.key);
    Deno.env.set("ZENITH_FILES_S3_SECRET_ACCESS_KEY", S3.key);
  }
  const sessionKey = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
  const start = async () => {
    const { handler, engine } = await createZenithApp({
      appId,
      masterKey: master,
      serverURL: "http://localhost:1/parse",
      port: 1,
      databaseURI: `${MONGO}/${appId}?directConnection=true`,
      features: { mediaSfu: true, multiTenant: true, metering: true },
      liveQuery: { fanout: "mongo" },
      rateLimit: { requestsPerMinute: 100_000 },
      sfu: {
        server: { type: "livekit", url: LIVEKIT.url, apiUrl, apiKey: LIVEKIT.key },
        recheckSeconds: 5,
        recording: !!S3.endpoint,
        ...config,
      },
      ...(S3.endpoint ? { files: { s3: { bucket: "calls", endpoint: S3.endpoint } } } : {}),
      engineAuth: {
        issuer: ea.url,
        clientId: "zenith",
        audience: AUD,
        libDir: LIB_DIR,
        sessionKey,
      },
    } as any) as any;
    const srv = serve((req, info) => {
      (req as any).__socketAddr = info.remoteAddr;
      return handler(req);
    });
    const call = async (
      method: string,
      path: string,
      o: { body?: unknown; token?: string; master?: boolean; key?: string; from?: string } = {},
    ) => {
      const req = new Request(`http://zenith.test${path}`, {
        method,
        headers: {
          "X-Parse-Application-Id": appId,
          "content-type": "application/json",
          ...(o.token ? { "X-Parse-Session-Token": o.token } : {}),
          ...(o.master ? { "X-Parse-Master-Key": master } : {}),
          ...(o.key ? { authorization: `Bearer ${o.key}` } : {}),
        },
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
      });
      (req as any).__socketAddr = { hostname: o.master ? "127.0.0.1" : o.from ?? "198.51.100.40" };
      const r = await handler(req);
      return { status: r.status as number, body: await r.json().catch(() => null) as any };
    };
    return { engine, handler, srv, call, piece: engine["media-sfu"] };
  };
  const a = await start(), b = await start();

  /** Every delivery of LiveKit, and where each went. */
  const hooks: { event: string; status: number }[] = [];
  const hookPath = { path: "/sfu/webhook" };
  const receiver = Deno.serve(
    { hostname: "127.0.0.1", port: LIVEKIT.hooks, onListen: () => {} },
    async (req) => {
      const body = await req.arrayBuffer();
      const to = [a, b][hooks.length % 2];
      const forward = new Request(`http://zenith.test${hookPath.path}?appId=${appId}`, {
        method: "POST",
        headers: req.headers,
        body,
      });
      (forward as any).__socketAddr = { hostname: "127.0.0.1" };
      const r = await to.handler(forward);
      hooks.push({ event: JSON.parse(new TextDecoder().decode(body)).event, status: r.status });
      return r;
    },
  );
  let people = 0;
  const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
  const db = client.db(appId);
  return {
    appId,
    a,
    b,
    api,
    apiUrl,
    hooks,
    hookPath,
    db,
    async signup(name: string) {
      const r = await a.call("POST", "/users", {
        // Each person from their own address: signing up has a limit for each.
        from: `198.51.100.${++people}`,
        body: { username: name, email: `${name}@example.test`, password: PASSWORD },
      });
      if (r.status !== 201) throw new Error(JSON.stringify(r.body));
      return { id: r.body.objectId as string, token: r.body.sessionToken as string };
    },
    /** What Zenith says was recorded in a room, and what is in the bucket and in LiveKit. */
    async recorded(roomId: string) {
      if (!S3.endpoint) return { recordings: [], contents: 0, egress: 0 };
      const recordings = await a.piece.recordings({ roomId });
      const { client, bucket, prefix } = s3FilesSettings(
        { bucket: "calls", endpoint: S3.endpoint },
        appId,
      );
      const list = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }));
      const sfu = await liveKit(
        { type: "livekit", url: LIVEKIT.url, apiKey: LIVEKIT.key },
        LIVEKIT.secret,
        { allowInsecure: true, policy: { allowHttp: true, allowPrivate: true } },
      );
      const rooms = await db.collection("_MediaRecording").distinct("room") as string[];
      const made = await Promise.all(rooms.map((r) => sfu.recorder!.list(r)));
      return { recordings, contents: list.KeyCount ?? 0, egress: made.flat().length };
    },
    async stop() {
      for (const x of [a, b]) {
        x.engine.mediaRooms.closeAll();
        await x.srv.server.shutdown();
      }
      await new Promise((r) => setTimeout(r, 300));
      await stopBackground(a.engine);
      await stopBackground(b.engine);
      await receiver.shutdown();
      await proxy.shutdown();
      await db.dropDatabase();
      await client.close();
      await (ea as any).stop?.();
    },
  };
}
export type SfuLab = Awaited<ReturnType<typeof sfuLab>>;
