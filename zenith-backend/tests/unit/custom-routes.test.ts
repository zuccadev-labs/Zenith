/**
 * Cloud Code's own routes (Zen.API.defineRoute and the cloud trait's express.*) are served by the router with its
 * access rules, after the engine's routes. Before, both kept them in lists nothing read.
 */
import { assertEquals, assertThrows } from "@std/assert";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { composeZenith } from "../../src/core/compose.ts";
import { buildDynamicRouter } from "../../src/core/router.ts";
import { Zen } from "../../src/core/cloud.ts";
import { CloudCodeTrait } from "../../src/traits/cloud/cloudcode.trait.ts";

const stub = (name: string, cap: string) =>
  createTraitDescriptor({
    name,
    provides: [cap],
    consumes: [],
    state: [],
    runtimes: ["deno"],
    create: () => ({ [cap]: {} }),
  });

const ANON = {};
const MASTER = { masterKey: true };
const user = (id: string, roles: string[] = []) => ({ auth: { userId: id, roles } });
const KEY = { apiKey: { id: "k1", scopes: ["data:read"], env: "live" } };

function boot() {
  const traits = composeZenith([
    stub("Db", "db"),
    stub("Acl", "acl"),
    stub("Schema", "schema"),
    CloudCodeTrait,
  ]).traits as any;
  return { cloud: traits.cloud, traits };
}

async function call(
  traits: Record<string, unknown>,
  method: string,
  path: string,
  ctx: Record<string, unknown>,
  body?: unknown,
) {
  const dispatch = buildDynamicRouter({ traits }).dispatch();
  const res = await dispatch(
    new Request(`http://x${path}`, {
      method,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    ctx as any,
  );
  return { status: res.status, body: await res.json() };
}

Deno.test("Zen.API.defineRoute: served, master-only unless it says otherwise", async () => {
  const { traits } = boot();
  Zen.API.defineRoute({
    method: "GET",
    path: "/custom/report",
    handler: () => Response.json({ ok: true }),
  });
  assertEquals((await call(traits, "GET", "/custom/report", ANON)).status, 401);
  assertEquals((await call(traits, "GET", "/custom/report", user("ana"))).status, 403);
  assertEquals(await call(traits, "GET", "/custom/report", MASTER), {
    status: 200,
    body: { ok: true },
  });
});

Deno.test("Zen.API.defineRoute: user access, roles and API keys", async () => {
  const { traits } = boot();
  Zen.API.defineRoute({
    method: "POST",
    path: "/custom/approve/:id",
    access: "user",
    security: { requireRoles: ["role:managers"] },
    handler: (_req, ctx) => Response.json({ id: ctx.params.id, by: ctx.user.objectId }),
  });
  Zen.API.defineRoute({
    method: "GET",
    path: "/custom/feed",
    access: "public",
    security: { requireApiKey: true },
    handler: () => Response.json({ feed: [] }),
  });
  assertEquals((await call(traits, "POST", "/custom/approve/7", ANON)).status, 401);
  const noRole = await call(traits, "POST", "/custom/approve/7", user("bob"));
  assertEquals([noRole.status, noRole.body.code], [403, 119]);
  assertEquals(await call(traits, "POST", "/custom/approve/7", user("ana", ["managers"])), {
    status: 200,
    body: { id: "7", by: "ana" },
  });
  // A user route without `scope` refuses API keys, as the engine's routes do.
  assertEquals((await call(traits, "POST", "/custom/approve/7", KEY)).status, 403);

  assertEquals((await call(traits, "GET", "/custom/feed", user("ana"))).status, 403);
  assertEquals((await call(traits, "GET", "/custom/feed", KEY)).body, { feed: [] });
  assertEquals((await call(traits, "GET", "/custom/feed", MASTER)).status, 200);
});

Deno.test("express.* is defineRoute: JSON in and out, path parameters, same access rules", async () => {
  const { traits, cloud } = boot();
  cloud.express.post(
    "/custom/echo/:kind",
    ({ params, query, user }: any) => ({ params, query, user: user?.objectId }),
    { access: "user" },
  );
  cloud.express.get("/custom/closed", () => "secret");
  const r = await call(traits, "POST", "/custom/echo/note?x=1", user("ana"), { a: 1 });
  assertEquals(r, {
    status: 200,
    body: { params: { a: 1, kind: "note" }, query: { x: "1" }, user: "ana" },
  });
  assertEquals((await call(traits, "GET", "/custom/closed", user("ana"))).status, 403);
  assertEquals((await call(traits, "GET", "/custom/closed", MASTER)).body, "secret");
  assertThrows(() => cloud.express.get("/custom/bad", "not a function"));
});

Deno.test("Cloud Code routes come after the engine's: they cannot shadow one", async () => {
  const { traits } = boot();
  Zen.API.defineRoute({
    method: "GET",
    path: "/functions",
    access: "public",
    handler: () => Response.json({ hijacked: true }),
  });
  const r = await call(traits, "GET", "/functions", MASTER);
  assertEquals(Array.isArray(r.body.functions), true);
  // The same method and path again replaces the route instead of adding a second one.
  Zen.API.defineRoute({ method: "GET", path: "/custom/v", handler: () => Response.json(1) });
  Zen.API.defineRoute({ method: "GET", path: "/custom/v", handler: () => Response.json(2) });
  assertEquals((await call(traits, "GET", "/custom/v", MASTER)).body, 2);
  assertEquals(
    Zen.API.getRoutes().filter((x) => x.path === "/custom/v").length,
    1,
  );
  assertThrows(() =>
    Zen.API.defineRoute({ method: "GET", path: "no-slash", handler: () => new Response() })
  );
  assertThrows(() =>
    Zen.API.defineRoute({ method: "TRACE" as any, path: "/x", handler: () => new Response() })
  );
});
