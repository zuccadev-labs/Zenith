/**
 * What the LiveKit provider signs, asks and believes (traits/media/sfu-providers.ts), against a local HTTP server.
 * tests/integration/media-sfu-livekit.test.ts does it with LiveKit.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { hmac, sha256, toBase64, toBase64Url } from "../../src/core/crypto.ts";
import { liveKit, SfuError } from "../../src/traits/media/sfu-providers.ts";

const SECRET = "a-secret-that-is-only-for-this-test-0123";
const endpoint = { type: "livekit" as const, url: "wss://livekit.example.com", apiKey: "key" };
const text = new TextEncoder();
const claimsOf = (token: string) =>
  JSON.parse(atob(token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/")));
const jwt = async (claims: unknown, secret = SECRET, header: unknown = { alg: "HS256" }) => {
  const s = (o: unknown) => toBase64Url(text.encode(JSON.stringify(o)));
  const body = `${s(header)}.${s(claims)}`;
  return `${body}.${toBase64Url(await hmac("sha256", text.encode(secret), body))}`;
};

Deno.test("livekit: a token names one room, never administers it, and denies what LiveKit gives by default", async () => {
  const p = await liveKit(endpoint, SECRET, { now: () => 1_000_000_000 });
  const g = { room: "zen_x", identity: "ana#1", ttlSeconds: 60 };
  const c = claimsOf(await p.token({ ...g, publish: ["audio"] }));
  assertEquals([c.iss, c.sub, c.exp], ["key", "ana#1", 1_000_060]);
  assertEquals(c.video, {
    room: "zen_x",
    roomJoin: true,
    canSubscribe: true,
    canPublish: true,
    canPublishSources: ["microphone", "screen_share_audio"],
    canPublishData: false,
    canUpdateOwnMetadata: false,
  });
  assertEquals(claimsOf(await p.token({ ...g, publish: [] })).video.canPublish, false);
});

Deno.test("livekit: the recorder writes in the bucket it is given, and what it says is told as it is", async () => {
  const asked: { path: string; video: unknown; body: any }[] = [];
  let answer: () => Response = () => new Response();
  const srv = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    const token = req.headers.get("authorization")!.slice(7);
    asked.push({
      path: new URL(req.url).pathname,
      video: claimsOf(token).video,
      body: await req.json(),
    });
    return answer();
  });
  try {
    const { recorder } = await liveKit(
      { ...endpoint, apiUrl: `http://127.0.0.1:${srv.addr.port}` },
      SECRET,
      { policy: { allowHttp: true, allowPrivate: true } },
    );
    const to = {
      bucket: "b",
      path: "app/k.mp4",
      region: "eu-west-1",
      endpoint: "https://s3.example.com",
      forcePathStyle: true,
      accessKeyId: "id",
      secretAccessKey: "s3-secret",
    };
    const info = (status: string, extra = {}) => ({
      egress_id: "EG_1",
      status,
      file_results: [{ filename: "app/k.mp4", duration: "9400000000" }],
      ...extra,
    });
    answer = () => Response.json(info("EGRESS_STARTING"));
    assertEquals((await recorder!.start("zen_x", to)).state, "starting");
    const [{ path, video, body }] = asked;
    assertEquals([path, video], ["/twirp/livekit.Egress/StartRoomCompositeEgress", {
      roomRecord: true,
    }]);
    assertEquals([body.room_name, body.file_outputs[0].filepath, body.file_outputs[0].s3], [
      "zen_x",
      "app/k.mp4",
      {
        access_key: "id",
        secret: "s3-secret",
        region: "eu-west-1",
        endpoint: "https://s3.example.com",
        bucket: "b",
        force_path_style: true,
      },
    ]);
    answer = () =>
      Response.json({
        items: ["ACTIVE", "ENDING", "COMPLETE", "LIMIT_REACHED", "ABORTED", "NEW_ONE"].map((s) =>
          info(`EGRESS_${s}`)
        ),
      });
    const list = await recorder!.list("zen_x");
    assertEquals(list.map((r) => r.state), [
      "recording",
      "saving",
      "done",
      "done",
      "failed",
      "failed",
    ]);
    assertEquals([list[0].path, list[0].seconds], ["app/k.mp4", 9]);
    // What LiveKit 1.14.1 says with no Egress running, and of one that is over.
    answer = () =>
      Response.json({ code: "unavailable", msg: "no response from servers" }, { status: 503 });
    await assertRejects(() => recorder!.start("zen_x", to), SfuError, "Egress service");
    answer = () => Response.json({ code: "failed_precondition", msg: "over" }, { status: 412 });
    await recorder!.stop("EG_1");
  } finally {
    await srv.shutdown();
  }
});

Deno.test("livekit: a webhook is believed only with our signature over that body, in time", async () => {
  const now = 1_800_000_000;
  const p = await liveKit(endpoint, SECRET, { now: () => now * 1000 });
  const body = text.encode(JSON.stringify({
    id: "EV_1",
    event: "participant_joined",
    createdAt: String(now),
    room: { name: "zen_x", sid: "RM_1" },
    participant: { identity: "ana#1", sid: "PA_1", joinedAt: String(now - 1) },
  }));
  const good = {
    iss: "key",
    nbf: now,
    exp: now + 300,
    sha256: toBase64(await sha256(body)),
  };
  const read = (authorization: string, b = body) =>
    p.webhook(b, new Headers(authorization ? { authorization } : {}));
  assertEquals(await read(await jwt(good)), {
    id: "EV_1",
    type: "joined",
    room: "zen_x",
    roomSid: "RM_1",
    at: now,
    identity: "ana#1",
    sid: "PA_1",
    joinedAt: now - 1,
  });
  const bad: Record<string, string> = {
    "no signature": "",
    "another secret": await jwt(good, "x".repeat(40)),
    "another key": await jwt({ ...good, iss: "other" }),
    "another algorithm": await jwt(good, SECRET, { alg: "none" }),
    "unsigned": (await jwt(good)).split(".").slice(0, 2).join(".") + ".",
    "expired": await jwt({ ...good, exp: now - 61 }),
    "not yet": await jwt({ ...good, nbf: now + 61 }),
    "without an end": await jwt({ ...good, exp: undefined }),
    // Whoever is in a room holds a token signed with the same key.
    "a member's token": await p.token({
      room: "zen_x",
      identity: "ana#1",
      publish: [],
      ttlSeconds: 60,
    }),
  };
  for (const [what, authorization] of Object.entries(bad)) {
    assertEquals(await read(authorization), null, what);
  }
  assertEquals(await read(await jwt(good), new Uint8Array([...body, 32])), null, "another body");
});

Deno.test("livekit: an internal address is not called unless the operator opened it, and errors carry no secret", async () => {
  let calls = 0;
  let answer = () => Response.json({ name: "r" });
  const srv = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, () => {
    calls++;
    return answer();
  });
  const origin = `http://127.0.0.1:${srv.addr.port}`;
  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => warned.push(a.join(" "));
  try {
    const at = { ...endpoint, apiUrl: origin };
    const closed = await liveKit(at, SECRET);
    assertEquals((await assertRejects(() => closed.open("r", 2), SfuError)).kind, "unavailable");
    assertEquals(calls, 0);

    const p = await liveKit(at, SECRET, { policy: { allowHosts: [origin] } });
    await p.open("r", 2);
    assertEquals(calls, 1);
    answer = () => new Response(SECRET, { status: 401 });
    const no = await assertRejects(() => p.open("r", 2), SfuError);
    assertEquals(no.kind, "rejected");
    answer = () => Response.json({ code: "not_found" }, { status: 404 });
    await p.remove("r", "gone#1");
    // Another 404 is not "already gone": an address that is not LiveKit must not pass for a removal.
    answer = () => new Response("not here", { status: 404 });
    await assertRejects(() => p.remove("r", "gone#1"), SfuError);
    assert(!`${no.message} ${warned.join(" ")}`.includes(SECRET));
  } finally {
    console.warn = warn;
    await srv.shutdown();
  }
});

Deno.test("livekit: a bad address, key or secret is refused", async () => {
  for (
    const [c, secret] of [
      [{ url: "ws://livekit.example.com" }, SECRET],
      [{ url: "wss://user:pass@livekit.example.com" }, SECRET],
      [{ apiUrl: "file:///etc/passwd" }, SECRET],
      [{ apiKey: "a b" }, SECRET],
      [{}, "short"],
    ] as const
  ) await assertRejects(() => liveKit({ ...endpoint, ...c }, secret), Error);
});
