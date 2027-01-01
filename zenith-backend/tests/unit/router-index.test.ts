/**
 * The router's index must never change which route answers: the reference is the plain scan it replaced, every
 * pattern tried in mounting order.
 */
import { assert, assertEquals } from "@std/assert";
import { ZenithRouter } from "../../src/core/router.ts";

const ok = () => Promise.resolve(new Response(null));
const TEMPLATES = [
  "/",
  "/health",
  "/classes/:className",
  "/classes/:className/:objectId",
  "/classes/_Installation",
  "/classes/_Installation/:objectId",
  "/users/me",
  "/users",
  "/:any/fixed",
  "/files/:filename",
  "/files/:objectId/:filename",
  "/openapi.json",
  "/wild/*",
  "/opt/:id?",
  "/num/:n(\\d+)",
  "/pre-:id/x",
  "/a/b/c/d/:e",
  "/t/:tenantId/cms/content/:type/:slug",
];
const PATHS = [
  ...["/", "/health", "/health/", "//health", "/HEALTH", "/classes", "/classes/", "/classes/Note"],
  ...[
    "/classes/Note/abc",
    "/classes/_Installation",
    "/classes/_Installation/x",
    "/classes/a%2Fb/c",
  ],
  ...["/users", "/users/me", "/users/abc", "/roles", "/roles/x", "/installations/x", "/zzz/fixed"],
  ...["/health/fixed", "/files/a.png", "/files/id/a%20b.png", "/files/id/ñ.png", "/openapi.json"],
  ...["/openapi_json", "/wild/", "/wild/a/b/c", "/opt", "/opt/1", "/num/12", "/num/x", "/pre-1/x"],
  ...["/a/b/c/d/e", "/a/b/c/d", "/t/acme/cms/content/post/hello", "/%68ealth", "/a/../health"],
  ...[
    "/a/%2e%2e/health",
    "/./health",
    "/classes/a:b",
    "/classes/a b",
    "/classes/a+b/c;d=1",
    "/nope",
  ],
  "/" + "x/".repeat(60),
];

Deno.test("router: the index picks the same route and parameters as trying every pattern", () => {
  for (const templates of [TEMPLATES, [...TEMPLATES].reverse()]) {
    const router = new ZenithRouter();
    for (const t of templates) router.on("GET", t, ok, "public");
    router.on("POST", "/users", ok, "public");
    const plain = templates.map((t) => new URLPattern({ pathname: t }));
    for (const path of PATHS) {
      // deno-lint-ignore no-explicit-any
      const aliased = (ZenithRouter as any).aliased("GET", path);
      const expected = plain.find((p) => p.test({ pathname: aliased }));
      // deno-lint-ignore no-explicit-any
      const found = (router as any).resolve("GET", path);
      assertEquals(found?.route.pattern.pathname, expected?.pathname, path);
      assertEquals(
        found?.match.pathname.groups,
        expected?.exec({ pathname: aliased })?.pathname.groups,
        path,
      );
    }
  }
});

Deno.test("router: a route added later is found, and unknown paths do not fill the index", () => {
  const router = new ZenithRouter();
  router.on("GET", "/a/:id", ok, "public");
  assertEquals(router.routeOf("GET", "/b/1"), undefined);
  router.on("GET", "/b/:id", ok, "public");
  assertEquals(router.routeOf("GET", "/b/1"), "/b/:id");
  for (let i = 0; i < 5000; i++) router.routeOf("GET", `/scan${i}/${"x/".repeat(i % 80)}`);
  // deno-lint-ignore no-explicit-any
  assert((router as any).index.byStart.size < 100);
});

Deno.test("router: Parse's aliases are whole segments, so an app's own paths keep their name", () => {
  const router = new ZenithRouter();
  for (const t of ["/classes/:className", "/classes/:className/:objectId"]) {
    router.on("GET", t, ok, "public");
  }
  const own = ["/users-report", "/usersByCity/:city", "/roles_export", "/installations.csv"];
  for (const t of own) router.on("GET", t, ok, "public");
  assertEquals(
    ["/users-report", "/usersByCity/leon", "/roles_export", "/installations.csv"]
      .map((p) => router.routeOf("GET", p)),
    own,
  );
  for (const p of ["/users", "/roles", "/installations"]) {
    assertEquals(router.routeOf("GET", p), "/classes/:className");
    assertEquals(router.routeOf("GET", `${p}/x`), "/classes/:className/:objectId");
  }
});
