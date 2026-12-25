/**
 * A resumable upload over real connections, between two engines of one app on MongoDB: the first one loses the client
 * halfway through and the second one, as after a restart or on another replica, takes the rest.
 *
 * Needs ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999.
 */
import { assert, assertEquals } from "@std/assert";
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const MIB = 1024 * 1024;

Deno.test({
  name: "resumable uploads: cut on one engine, finished on another, over HTTP and MongoDB",
  ignore: !MONGO,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const dir = await Deno.makeTempDir({ prefix: "zenith-tus-boot-" });
    Deno.env.set("ZENITH_FILES_DIR", dir);
    const appId = `tus${Date.now()}`;
    const masterKey = crypto.randomUUID() + crypto.randomUUID();
    const boot = async () => {
      const { handler } = await createZenithApp({
        appId,
        masterKey,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/?directConnection=true`,
        files: { maxBytes: 64 * MIB },
      } as any);
      return Deno.serve({ port: 0, hostname: "127.0.0.1", onListen() {} }, handler as any);
    };
    const servers = [await boot(), await boot()];
    const [a, b] = servers.map((s) => `http://127.0.0.1:${s.addr.port}`);
    const headers = {
      "X-Parse-Application-Id": appId,
      "X-Parse-Master-Key": masterKey,
      "Tus-Resumable": "1.0.0",
    };
    const mongo = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
    try {
      const all = new Uint8Array(20 * MIB).map((_, i) => 32 + (i * 7 + Math.floor(i / 997)) % 90);
      const made = await fetch(`${a}/zen/uploads`, {
        method: "POST",
        headers: {
          ...headers,
          "Upload-Length": String(all.byteLength),
          "Upload-Metadata": `filename ${btoa("a.txt")},filetype ${btoa("text/plain")}`,
        },
      });
      assertEquals(made.status, 201, await made.text());
      const path = new URL(made.headers.get("location")!).pathname;

      // A client that announces everything, sends 11 MiB and loses the network.
      const conn = await Deno.connect({ hostname: "127.0.0.1", port: servers[0].addr.port });
      const w = conn.writable.getWriter();
      await w.write(new TextEncoder().encode(
        [
          `PATCH ${path} HTTP/1.1`,
          "Host: 127.0.0.1",
          ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
          "Content-Type: application/offset+octet-stream",
          "Upload-Offset: 0",
          `Content-Length: ${all.byteLength}`,
          "",
          "",
        ].join("\r\n"),
      ));
      await w.write(all.slice(0, 11 * MIB));
      const at = async (base: string) =>
        Number(
          (await fetch(base + path, { method: "HEAD", headers })).headers.get("upload-offset"),
        );
      // Still open and silent: the other engine asks for the upload and gets what the first one received.
      const offset = await at(b);
      assert(offset > 8 * MIB && offset <= 11 * MIB, `${offset} bytes were kept`);
      await w.close().catch(() => {});

      const end = await fetch(b + path, {
        method: "PATCH",
        headers: {
          ...headers,
          "Content-Type": "application/offset+octet-stream",
          "Upload-Offset": String(offset),
        },
        body: all.slice(offset),
      });
      assertEquals(end.status, 204, await end.text());
      assertEquals(await at(a), all.byteLength);
      const got = new Uint8Array(
        await (await fetch(end.headers.get("zen-file-url")!)).arrayBuffer(),
      );
      assert(got.length === all.length && got.every((v, i) => v === all[i]), "the same file");

      const records = mongo.db(appId).collection("_FileUpload");
      const keys = (await records.indexes()).flatMap((i) => Object.keys(i.key));
      assert(["uploadId", "quota", "expiresAt"].every((k) => keys.includes(k)), keys.join());
      // An API key lists and deletes what it uploaded, on the real database.
      const minted = await (await fetch(`${a}/zen/api-keys`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "files", scopes: ["files:read", "files:write"] }),
      })).json();
      const key = {
        "X-Parse-Application-Id": appId,
        "Authorization": `Bearer ${minted.value ?? minted.key}`,
      };
      const put = await fetch(`${a}/files/b.txt`, {
        method: "POST",
        headers: { ...key, "Content-Type": "text/plain" },
        body: "hi",
      });
      const { name } = await put.json();
      const list = async () =>
        (await (await fetch(`${b}/zen/files`, { headers: key })).json()).results.map((f: any) =>
          f.name
        );
      assertEquals(await list(), [name]);
      const del = await fetch(`${b}/zen/files/${name}`, { method: "DELETE", headers: key });
      assertEquals([del.status, await del.text()], [200, "{}"]);
      assertEquals(await list(), []);

      // Through /classes only the master key reaches the records.
      const read = await fetch(`${a}/classes/_FileUpload`, {
        headers: { "X-Parse-Application-Id": appId },
      });
      assert(read.status >= 400, String(read.status));
      await read.body?.cancel();
    } finally {
      await mongo.db(appId).dropDatabase();
      await mongo.close();
      await Promise.all(servers.map((s) => s.shutdown()));
      Deno.env.delete("ZENITH_FILES_DIR");
      await Deno.remove(dir, { recursive: true });
    }
  },
});
