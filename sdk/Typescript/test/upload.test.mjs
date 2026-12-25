// ZenithUpload: resumable uploads (tus 1.0.0) against a server that keeps what arrived, fails and refuses. The real
// server is tested in zenith-backend/tests/integration/files-resumable*.test.ts. Runs on the build: `npm test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Zenith, ZenithFile, ZenithUpload } from "../dist/index.js";

Zenith.initialize({ appId: "up-app", serverURL: "http://zenith.invalid" });

/** A server of one upload. `fault(call, n)` may throw (no network), or answer in its place. */
function serve(fault = () => undefined) {
  const s = { calls: [], bytes: "", length: 0, metadata: "", deleted: false };
  const answer = (status, headers = {}, body = null) => new Response(body, { status, headers });
  const file = { "Zen-File-Name": "abc_v.txt", "Zen-File-Url": "http://zenith.invalid/files/1/abc_v.txt" };
  globalThis.fetch = async (url, init) => {
    const h = init.headers;
    const call = { method: init.method, path: new URL(String(url)).pathname, offset: h["Upload-Offset"] };
    s.calls.push(call);
    assert.equal(h["Tus-Resumable"], "1.0.0");
    assert.equal(h["X-Parse-Application-Id"], "up-app");
    init.signal?.throwIfAborted();
    const text = init.body ? await init.body.text() : "";
    const faulty = await fault(call, s.calls.length, s, text, init.signal);
    if (faulty) return faulty;
    if (init.method === "POST") {
      s.length = Number(h["Upload-Length"]);
      s.metadata = h["Upload-Metadata"];
      return answer(201, { Location: "https://elsewhere.invalid/parse/zen/uploads/u-1" });
    }
    assert.equal(call.path, "/zen/uploads/u-1");
    if (init.method === "DELETE") return (s.deleted = true, answer(204));
    if (init.method === "PATCH") {
      if (Number(call.offset) !== s.bytes.length) return answer(409, {}, "{}");
      assert.equal(h["Content-Type"], "application/offset+octet-stream");
      s.bytes += text;
    }
    return answer(init.method === "HEAD" ? 200 : 204, {
      "Upload-Offset": String(s.bytes.length),
      "Upload-Length": String(s.length),
      ...(s.bytes.length === s.length ? file : {}),
    });
  };
  return s;
}
const blob = (text) => new Blob([text], { type: "text/plain" });

test("sends pieces, tells the progress and gives the file", async () => {
  const s = serve();
  const seen = [];
  const up = new ZenithUpload("ñ v.txt", blob("0123456789"), { chunkBytes: 4, onProgress: (p) => seen.push(p.loaded) });
  assert.throws(() => up.toJSON());
  assert.deepEqual(await up.start(), { name: "abc_v.txt", url: "http://zenith.invalid/files/1/abc_v.txt" });
  assert.equal(s.bytes, "0123456789");
  assert.deepEqual(seen, [0, 4, 8, 10]);
  assert.equal(s.metadata, `filename ${Buffer.from("ñ v.txt").toString("base64")},filetype ${Buffer.from("text/plain").toString("base64")}`);
  assert.deepEqual(up.toJSON(), { __type: "File", name: "abc_v.txt", url: "http://zenith.invalid/files/1/abc_v.txt" });
});

test("after a cut and a restart it asks for the offset and goes on from there", async () => {
  const s = serve((call, n, s, text) => {
    if (n === 2) {
      s.bytes += text.slice(0, 3); // part of the piece arrived before the network went
      throw new TypeError("fetch failed");
    }
    if (n === 3) return new Response('{"code":1,"error":"starting"}', { status: 503 });
  });
  const up = new ZenithUpload("v.txt", blob("0123456789"), { chunkBytes: 5 });
  await up.start();
  assert.equal(s.bytes, "0123456789");
  assert.deepEqual(s.calls.map((c) => c.method + (c.offset ?? "")), ["POST", "PATCH0", "HEAD", "HEAD", "PATCH3", "PATCH8"]);
});

test("pause, resume, and going on in another visit with the id", async () => {
  let up;
  const s = serve((call, n, s) => {
    if (call.method === "PATCH" && s.bytes.length === 4 && !up.paused && n === 3) up.pause();
  });
  up = new ZenithUpload("v.txt", blob("0123456789"), { chunkBytes: 4 });
  const done = up.start();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(up.paused, true);
  const sent = s.calls.length;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.calls.length, sent, "nothing is sent while paused");
  const other = new ZenithUpload("v.txt", blob("0123456789"), { id: up.id, chunkBytes: 100 });
  await other.start();
  assert.equal(s.bytes, "0123456789");
  up.resume();
  assert.equal((await done).name, "abc_v.txt", "finished elsewhere, it gets the file too");
  await assert.rejects(new ZenithUpload("v.txt", blob("another"), { id: up.id }).start(), (e) => /not the file/.test(e.message));
});

test("cancel deletes what arrived, and a refusal is final", async () => {
  let up;
  const s = serve((call, n) => { if (n === 3) void up.cancel(); });
  up = new ZenithUpload("v.txt", blob("0123456789"), { chunkBytes: 4 });
  await assert.rejects(up.start(), (e) => /cancelled/.test(e.message));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(s.deleted, true);

  const no = serve(() => new Response('{"code":130,"error":"too large"}', { status: 413 }));
  await assert.rejects(new ZenithUpload("v.txt", blob("x")).start(), (e) => e.code === 130 && e.status === 413);
  assert.equal(no.calls.length, 1);
});

test("imageUrl adds what is asked, always in the same order", () => {
  const url = "http://zenith.invalid/files/1/a.png";
  assert.equal(ZenithFile.imageUrl(url, { format: "webp", width: 64, fit: "contain" }), `${url}?width=64&format=webp`);
  assert.equal(ZenithFile.imageUrl(`${url}?sig=a`, { fit: "cover", height: 64, width: 32 }), `${url}?sig=a&width=32&height=64&fit=cover`);
  assert.equal(ZenithFile.imageUrl(url, {}), url);
});

test("list and delete use the user's file routes", async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url));
    calls.push(`${init.method} ${u.pathname}${u.search}`);
    return new Response(init.method === "GET" ? '{"results":[{"__type":"File","name":"a.txt"}]}' : "{}", { status: 200 });
  };
  assert.deepEqual(await ZenithFile.list({ limit: 5 }), [{ __type: "File", name: "a.txt" }]);
  await ZenithFile.delete("a b.txt");
  assert.deepEqual(calls, ["GET /zen/files?limit=5", "DELETE /zen/files/a%20b.txt"]);
});

test("gives up after the failures it is told to", async () => {
  const s = serve(() => { throw new TypeError("fetch failed"); });
  await assert.rejects(new ZenithUpload("v.txt", blob("x"), { retries: 1 }).start(), TypeError);
  assert.equal(s.calls.length, 2);
});
