/**
 * The operator's CRM and ERP (`/admin/crm`, `/admin/erp`) in a real app against MongoDB and the real engine-auth:
 * the permission decides, a customer's administrator without a role of the operator gets nothing, stock and payments
 * hold with two people at once, and the lists of customers and licences are paged and counted.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 ENGINE_AUTH_BIN=… ZUTOOL_LIB_DIR=…
 */
import { assert, assertEquals } from "@std/assert";
import { createZenithApp } from "../../src/mod.ts";
import { MICRO_APPS, ZenApps } from "../../src/core/micro-apps.ts";
import { AUD, BIN, EngineAuth, LIB_DIR } from "./_engine_auth_lab.ts";

const MONGO = Deno.env.get("ZENITH_TEST_MONGO");
const PASSWORD = "otra frase larga para zenith";

Deno.test({
  name: "the operator's CRM and ERP by permission, with paged customers and licences",
  ignore: !MONGO || !BIN || !LIB_DIR,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ea = await EngineAuth.start();
    const { MongoClient } = await import("mongodb");
    const client = await new MongoClient(MONGO!).connect();
    const appId = `biz${Date.now()}`;
    try {
      MICRO_APPS.clear();
      ZenApps.define({ id: "docs", functions: "docs_", plans: { pro: { requestsPerMonth: 7 } } });
      const master = crypto.randomUUID() + crypto.randomUUID();
      const { handler } = await createZenithApp({
        appId,
        masterKey: master,
        serverURL: "http://localhost:1/parse",
        port: 1,
        databaseURI: `${MONGO}/${appId}?directConnection=true`,
        features: { admin: true, multiTenant: true, licenses: true },
        engineAuth: {
          issuer: ea.url,
          clientId: "zenith",
          audience: AUD,
          libDir: LIB_DIR,
          sessionKey: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
        },
      } as any);
      const call = async (
        method: string,
        path: string,
        o: { body?: unknown; token?: string; master?: boolean } = {},
      ) => {
        const headers: Record<string, string> = {
          "X-Parse-Application-Id": appId,
          "content-type": "application/json",
        };
        if (o.token) headers["X-Parse-Session-Token"] = o.token;
        if (o.master) headers["X-Parse-Master-Key"] = master;
        const req = new Request(`http://zenith.test${path}`, {
          method,
          headers,
          body: o.body === undefined ? undefined : JSON.stringify(o.body),
        });
        (req as any).__socketAddr = { hostname: o.master ? "127.0.0.1" : "198.51.100.42" };
        const r = await handler!(req);
        return { status: r.status, body: await r.json().catch(() => null) };
      };
      const signup = async (name: string) => {
        const r = await call("POST", "/users", {
          body: { username: name, email: `${name}@example.test`, password: PASSWORD },
        });
        assertEquals(r.status, 201, JSON.stringify(r.body));
        return { id: r.body.objectId as string, token: r.body.sessionToken as string };
      };
      const team = await signup("team"), vera = await signup("vera"), carla = await signup("carla");
      const role = async (name: string, permissions: string[], userId: string) => {
        const found = (await call(
          "GET",
          `/classes/_Role?where=${encodeURIComponent(JSON.stringify({ name }))}`,
          { master: true },
        )).body.results[0];
        const users = {
          __op: "AddRelation",
          objects: [{ __type: "Pointer", className: "_User", objectId: userId }],
        };
        const r = found
          ? await call("PUT", `/classes/_Role/${found.objectId}`, { master: true, body: { users } })
          : await call("POST", "/classes/_Role", {
            master: true,
            body: { name, permissions, ACL: {}, users },
          });
        assert(r.status < 300, JSON.stringify(r.body));
      };
      await role("office", ["crm:*", "erp:*", "tenants:read", "licenses:read"], team.id);
      await role("viewer", ["*:read"], vera.id);

      // ── Customers and licences, paged ────────────────────────────────────────
      for (
        const [tenantId, name] of [["acme", "Aceros (Norte)"], ["beta", "Beta"], ["ceta", "C"]]
      ) {
        const r = await call("POST", "/tenants", { master: true, body: { tenantId, name } });
        assertEquals(r.status, 201, JSON.stringify(r.body));
        const l = await call("POST", "/licenses", {
          master: true,
          body: { tenantId, app: "docs", plan: "pro" },
        });
        assertEquals(l.status, 201, JSON.stringify(l.body));
      }
      const added = await call("POST", "/tenants/acme/members", {
        master: true,
        body: { userId: carla.id, role: "admin" },
      });
      assert(added.status < 300, JSON.stringify(added.body));
      const t = team.token;
      const page = await call("GET", "/admin/tenants?limit=1&skip=1&count=1", { token: t });
      assertEquals([page.body.results.map((x: any) => x.tenantId), page.body.count], [["beta"], 3]);
      const found = await call("GET", `/admin/tenants?count=1&q=${encodeURIComponent("(NORTE")}`, {
        token: t,
      });
      assertEquals([found.body.results.length, found.body.count], [1, 1]);
      const lic = await call("GET", "/admin/licenses?limit=2&count=1", { token: t });
      assertEquals([lic.body.results.length, lic.body.count], [2, 3]);

      // ── Who gets in ──────────────────────────────────────────────────────────
      for (
        const path of [
          "/admin/crm/contacts",
          "/admin/crm/pipeline/summary",
          "/admin/crm/people",
          "/admin/erp/products",
          "/admin/erp/invoices",
          "/admin/erp/employees",
          "/admin/tenants",
          "/admin/licenses",
        ]
      ) assertEquals((await call("GET", path, { token: carla.token })).status, 403, path);
      assertEquals((await call("GET", "/admin/crm/contacts")).status, 401);
      assertEquals((await call("GET", "/admin/erp/employees", { token: vera.token })).status, 403);
      const me = (await call("GET", "/admin/me", { token: carla.token })).body;
      assert(me.pieces.includes("crm") && me.pieces.includes("erp"), JSON.stringify(me));
      assert(!me.pieces.includes("metering"), JSON.stringify(me));

      // ── CRM ──────────────────────────────────────────────────────────────────
      const post = async (path: string, body: unknown, status = 201) => {
        const r = await call("POST", path, { token: t, body });
        assertEquals(r.status, status, `${path} ${JSON.stringify(r.body)}`);
        return r.body;
      };
      const company = await post("/admin/crm/accounts", { name: "Aceros" });
      const contact = await post("/admin/crm/contacts", {
        name: "Eva",
        email: "eva@example.test",
        accountId: company.objectId,
      });
      const lead = await post("/admin/crm/leads", {
        contactId: contact.objectId,
        value: 900,
        currency: "EUR",
      });
      assertEquals(
        (await call("GET", "/zen/crm/contacts", { token: carla.token })).body.results,
        [],
      );
      const won = await post(`/admin/crm/leads/${lead.objectId}/convert`, { dealTitle: "Vigas" });
      assertEquals(won.deal.contact.objectId, contact.objectId);
      await post("/admin/crm/activities", {
        type: "note",
        subject: "Quiere vigas",
        dealId: won.deal.objectId,
      });
      const about = encodeURIComponent(JSON.stringify({ "deal.objectId": won.deal.objectId }));
      const timeline = await call("GET", `/admin/crm/activities?where=${about}&order=-date`, {
        token: vera.token,
      });
      assertEquals(timeline.body.results.map((a: any) => a.subject), ["Quiere vigas"]);
      const contacts =
        (await call("GET", "/admin/crm/contacts?count=1", { token: vera.token })).body;
      assertEquals(contacts.names.Account, { [company.objectId]: "Aceros" });
      assertEquals(contacts.names._User, { [team.id]: "team" });
      assertEquals(
        (await call("GET", "/admin/crm/pipeline/summary", { token: vera.token })).body.totals,
        [{ currency: "EUR", amount: 900 }],
      );
      const people = (await call("GET", "/admin/crm/people", { token: t })).body.results;
      assertEquals(people, [{ objectId: team.id, username: "team" }, {
        objectId: vera.id,
        username: "vera",
      }]);
      // Dario's role allows nothing by itself, but it is inside vera's.
      const dario = await signup("dario");
      await role("trainees", [], dario.id);
      const roleId = async (name: string) =>
        (await call("GET", "/classes/_Role", { master: true })).body.results.find((r: any) =>
          r.name === name
        )
          .objectId;
      const inside = await call("PUT", `/classes/_Role/${await roleId("viewer")}`, {
        master: true,
        body: {
          roles: {
            __op: "AddRelation",
            objects: [{
              __type: "Pointer",
              className: "_Role",
              objectId: await roleId("trainees"),
            }],
          },
        },
      });
      assertEquals(inside.status, 200, JSON.stringify(inside.body));
      const heirs = (await call("GET", "/admin/crm/people", { token: t })).body.results;
      assertEquals(heirs.map((p: any) => p.username), ["dario", "team", "vera"]);

      // ── ERP ──────────────────────────────────────────────────────────────────
      const product = await post("/admin/erp/products", {
        sku: "V-1",
        name: "Viga",
        salePrice: 10,
        stockQty: 5,
      });
      const stock = `/admin/erp/products/${product.objectId}/stock`;
      const taken = await Promise.all(
        Array.from(
          { length: 8 },
          () => call("POST", stock, { token: t, body: { change: -1, reason: "recuento" } }),
        ),
      );
      assertEquals(taken.map((r) => r.status).sort(), [200, 200, 200, 200, 200, 409, 409, 409]);
      await post(stock, { change: 3, reason: "recuento" }, 200);
      const order = await post("/admin/erp/orders", {
        type: "sale",
        accountId: company.objectId,
        items: [{ productId: product.objectId, qty: 2 }],
      });
      await post(`/admin/erp/orders/${order.objectId}/status`, { status: "approved" }, 200);
      const twice = await Promise.all(
        [1, 2].map(() => call("POST", `/admin/erp/orders/${order.objectId}/fulfill`, { token: t })),
      );
      assertEquals(twice.filter((r) => r.status === 200).length, 1, JSON.stringify(twice));
      assertEquals(
        (await call("GET", `/admin/erp/products/${product.objectId}`, { token: t })).body.stockQty,
        1,
      );

      // ── Warehouses: who may look, who may move, and names instead of ids ─────
      const read = async (path: string, token = t) =>
        await call("GET", `/admin/erp${path}`, { token });
      const shop = await post("/admin/erp/warehouses", { name: "Tienda" });
      const places = `/products/${product.objectId}/warehouses`;
      for (
        const path of ["/warehouses", `/warehouses/${shop.objectId}/stock`, places, "/movements"]
      ) {
        assertEquals((await read(path, carla.token)).status, 403, path);
        assertEquals((await read(path, vera.token)).status, 200, path);
      }
      const carry = {
        fromWarehouseId: "main",
        toWarehouseId: shop.objectId,
        qty: 1,
        reason: "tienda",
      };
      const move = `/admin/erp/products/${product.objectId}/transfer`;
      for (
        const [path, body] of [["/admin/erp/warehouses", { name: "x" }], [move, carry]] as const
      ) {
        assertEquals((await call("POST", path, { token: vera.token, body })).status, 403, path);
      }
      await post(move, carry, 200);
      await post(stock, { change: 4, reason: "recuento", warehouseId: shop.objectId }, 200);
      assertEquals(
        (await read(places)).body.results.map((w: any) => [w.warehouseName, w.quantity]),
        [["General", 0], ["Tienda", 5]],
      );
      assertEquals(
        (await read(`/warehouses/${shop.objectId}/stock?count=1`)).body,
        {
          results: [{
            productId: product.objectId,
            sku: "V-1",
            name: "Viga",
            unit: "unit",
            quantity: 5,
            total: 5,
          }],
          count: 1,
        },
      );
      const moves = (await read(`/movements?warehouseId=${shop.objectId}&count=1`)).body;
      assertEquals(
        [moves.count, moves.results.map((m: any) => m.type), moves.names],
        [2, ["adjustment", "transfer"], {
          _User: { [team.id]: "team" },
          Warehouse: { main: "General", [shop.objectId]: "Tienda" },
        }],
      );
      await call("PUT", `/admin/erp/warehouses/${shop.objectId}`, {
        token: t,
        body: { status: "inactive" },
      });
      assertEquals((await read(`/warehouses/${shop.objectId}`)).body.status, "inactive");

      const invoice = await post("/admin/erp/invoices", {
        accountId: company.objectId,
        orderId: order.objectId,
        lines: [{ description: "Vigas", qty: 2, price: 10, tax: 21 }],
      });
      assertEquals(invoice.total, 24.2);
      const inv = `/admin/erp/invoices/${invoice.objectId}`;
      await post(`${inv}/status`, { status: "sent" }, 200);
      const pays = await Promise.all(
        [1, 2].map(() => call("POST", `${inv}/payment`, { token: t, body: { method: "card" } })),
      );
      assertEquals(pays.map((r) => r.status).sort(), [200, 409], JSON.stringify(pays));
      assertEquals(await client.db(appId).collection("Payment").countDocuments(), 1);
      assertEquals(
        (await call("PUT", inv, { token: t, body: { notes: "x" } })).status,
        409,
      );
      // Who did it is on record.
      const trail = await client.db(appId).collection("ERP_Audit").find({
        referenceId: invoice.objectId,
      }).toArray();
      assert(
        trail.some((a) => a.action === "INVOICE_PAID" && JSON.stringify(a).includes(team.id)),
        JSON.stringify(trail),
      );

      // ── Tasks: paged and counted ─────────────────────────────────────────────
      for (const title of ["a", "b", "c"]) await post("/zen/tasks", { title });
      const tasks = (await call("GET", "/zen/tasks?limit=2&count=1", { token: t })).body;
      assertEquals([tasks.results.length, tasks.count], [2, 3]);
      assertEquals(
        (await call("GET", "/zen/tasks?count=1", { token: carla.token })).body,
        { results: [], count: 0 },
      );
    } finally {
      MICRO_APPS.clear();
      await client.db(appId).dropDatabase();
      await client.close();
      await ea.stop();
    }
  },
});
