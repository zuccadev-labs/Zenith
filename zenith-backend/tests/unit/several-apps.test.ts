/** Several apps in one process: which one a path is for (core/mount.ts) and whose is what each registers (app-scope.ts). */
import { assertEquals, assertThrows } from "@std/assert";
import { checkMounts, createMountHandler, mountPath } from "../../src/core/mount.ts";
import { AppMap, forgetApp, ZenAppRegistry } from "../../src/core/app-scope.ts";
import { zenithContext } from "../../src/core/context.ts";
import { corsHeadersFor, setCredentialedOrigins } from "../../src/core/pipeline.ts";
import { claimTraitClass, defineSchema, isTenantScoped } from "../../src/core/cloud-schema.ts";
import { Zen } from "../../src/core/cloud.ts";

const inApp = <T>(appId: string, fn: () => T): T => zenithContext.run({ appId, job: "test" }, fn);

const app = (path: string, appId: string) => ({
  path: mountPath(path),
  appId,
  handler: (req: Request, info?: { remoteAddr: Deno.Addr }) =>
    Promise.resolve(Response.json({
      appId,
      url: req.url,
      prefix: req.headers.get("x-forwarded-prefix"),
      peer: !!info,
    })),
});

Deno.test("mount: the longest path wins, a path is not a prefix of a word, and the root takes the rest", async () => {
  const handler = createMountHandler([
    app("/", "root"),
    app("/prod", "prod"),
    app("/prod/eu/", "eu"),
  ]);
  const ask = async (path: string, headers = {}) =>
    await (await handler(new Request(`http://h${path}`, { headers }))).json();
  assertEquals((await ask("/prod/classes/A?x=1")).url, "http://h/classes/A?x=1");
  assertEquals((await ask("/prod")).url, "http://h/");
  assertEquals((await ask("/prod/eu/x")).appId, "eu");
  assertEquals((await ask("/production/x")).appId, "root");
  assertEquals((await ask("/prod/x", { "x-forwarded-prefix": "/evil" })).prefix, "/prod");
  // The root has no prefix, and the client does not get to say one.
  assertEquals((await ask("/x", { "x-forwarded-prefix": "/evil" })).prefix, null);
  // What follows the mount is a path, never another host.
  assertEquals((await ask("/prod//evil.test/x")).url, "http://h//evil.test/x");
  assertEquals((await ask("/x")).peer, false);
});

Deno.test("mount: apps on one path are told apart by the application id", async () => {
  const handler = createMountHandler([app("/parse", "one"), app("/parse", "two")]);
  const ask = (init: RequestInit = {}, query = "") =>
    handler(new Request(`http://h/parse/x${query}`, init));
  assertEquals(
    (await (await ask({ headers: { "X-Parse-Application-Id": "two" } })).json()).appId,
    "two",
  );
  assertEquals((await (await ask({}, "?appId=one")).json()).appId, "one");
  assertEquals((await ask()).status, 403);
  assertEquals((await ask({ method: "OPTIONS" })).status, 204);
});

Deno.test("mount: what stops the boot, and what only warns", () => {
  const mount = (appId: string, databaseURI?: string) => ({ config: { appId, databaseURI } });
  assertThrows(() => checkMounts([mount("a"), mount("a")]), Error, 'id "a"');
  for (const bad of ["prod", "", "/a//b", "/a?b", "/a b"]) assertThrows(() => mountPath(bad));
  assertEquals([mountPath("/"), mountPath("/a/")], ["", "/a"]);
  const warned: string[] = [];
  const warn = (m: string) => void warned.push(m);
  // Without a database in the URI, each app's id names its own.
  checkMounts([mount("a", "mongodb://h:1/"), mount("b", "mongodb://h:1/")], warn);
  checkMounts([mount("a", "mongodb://h:1/x"), mount("b", "mongodb://h:1/y")], warn);
  assertEquals(warned, []);
  checkMounts(
    [mount("a", "mongodb://u:secret@h:1,g:1/x"), mount("b", "mongodb://g:1,h:1/x?w=1")],
    warn,
  );
  assertEquals([warned.length, warned[0].includes("secret")], [1, false]);
});

Deno.test("AppMap: the app's own first, then the shared; nothing of another app", () => {
  const map = new AppMap<string, number>();
  map.set("shared", 1).set("both", 1);
  inApp("a", () => map.set("both", 2).set("mine", 3));
  zenithContext.run({ appId: "a", everyApp: true }, () => map.set("boot", 4));
  assertEquals(inApp("a", () => [...map]), [["shared", 1], ["both", 2], ["boot", 4], ["mine", 3]]);
  assertEquals(inApp("b", () => [map.get("both"), map.has("mine"), map.size]), [1, false, 3]);
  // Outside every app only what is shared, unless there is just one app.
  assertEquals(map.get("mine"), undefined);
  ZenAppRegistry.set("a", {});
  try {
    assertEquals(map.get("mine"), 3);
    ZenAppRegistry.set("b", {});
    assertEquals(map.get("mine"), undefined);
  } finally {
    ZenAppRegistry.clear();
  }
  forgetApp("a");
  assertEquals(inApp("a", () => map.get("both")), 1);
});

Deno.test("each app has its classes, origins and events", async () => {
  inApp("a", () => defineSchema("Bill", {}, { tenantScoped: true }));
  assertEquals(
    [inApp("a", () => isTenantScoped("Bill")), inApp("b", () => isTenantScoped("Bill"))],
    [
      true,
      false,
    ],
  );
  // Not knowing the app, its limit applies.
  assertEquals(isTenantScoped("Bill"), true);
  inApp("b", () => claimTraitClass("Erp", "Order"));
  inApp("a", () => defineSchema("Order", {}));
  assertThrows(() => inApp("b", () => defineSchema("Order", {})), Error, "belongs to the trait");
  assertThrows(() => defineSchema("Order", {}), Error, "belongs to the trait");

  inApp("a", () => setCredentialedOrigins(["https://a.test"]));
  const req = new Request("http://h/", { headers: { origin: "https://a.test" } });
  const allowed = (id: string) =>
    inApp(id, () => corsHeadersFor(req)["Access-Control-Allow-Credentials"]);
  assertEquals([allowed("a"), allowed("b")], ["true", undefined]);

  const heard: string[] = [];
  Zen.Events.on("x.y.z", () => void heard.push("all"));
  inApp("a", () => Zen.Events.on("x.y.z", () => void heard.push("a")));
  await inApp("b", () => Zen.Events.emit("x.y.z"));
  await new Promise((r) => setTimeout(r, 10));
  assertEquals(heard, ["all"]);
});
