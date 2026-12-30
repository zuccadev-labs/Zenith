/**
 * The operator's customers and money (`/admin/tenants`, `/admin/licenses`, `/admin/usage`, `/admin/billing`) in a real
 * app against MongoDB and the real engine-auth. Stripe is a double behind the real adapter.
 *
 *   ZENITH_TEST_MONGO=mongodb://127.0.0.1:27999 ENGINE_AUTH_BIN=… ZUTOOL_LIB_DIR=…
 */
import { assert, assertEquals } from "@std/assert";
import { MICRO_APPS, ZenApps } from "../../src/core/micro-apps.ts";
import {
  createStripeAdapter,
  signStripePayload,
} from "../../src/adapters/billing/stripe.adapter.ts";
import { adminLab, MISSING } from "./_admin_lab.ts";
import { stripe } from "./_stripe_double.ts";

const opts = { ignore: MISSING, sanitizeResources: false, sanitizeOps: false };

Deno.test({
  name: "customers: members, invitations and erasing, by permission",
  ...opts,
  fn: async () => {
    MICRO_APPS.clear();
    ZenApps.define({
      id: "docs",
      functions: "docs_",
      plans: { pro: { requestsPerMonth: 7 } },
      ownerRoles: ["owner"],
    });
    const lab = await adminLab("cust", {
      features: { admin: true, multiTenant: true, licenses: true, metering: true, cms: true },
      cms: { panel: true, tenantRoles: { owner: ["cms:read", "cms:edit"] } },
    });
    const { call, asMaster } = lab;
    try {
      const team = await lab.signup("team"), vera = await lab.signup("vera");
      const carla = await lab.signup("carla"), otto = await lab.signup("otto");
      await lab.role("office", ["tenants:*", "licenses:read", "usage:read"], team.id);
      await lab.role("viewer", ["*:read"], vera.id);
      const token = team.token;

      // ── A customer ───────────────────────────────────────────────────────────
      const bad = await call("POST", "/admin/tenants", { token, body: { tenantId: "nameless" } });
      assertEquals([bad.status, bad.body.code], [400, 142]);
      for (const [tenantId, name] of [["acme", "Aceros"], ["beta", "Beta"]]) {
        const made = await call("POST", "/admin/tenants", { token, body: { tenantId, name } });
        assertEquals(made.status, 201, made.text);
        await asMaster("POST", "/licenses", { tenantId, app: "docs", plan: "pro" });
      }
      assertEquals(
        (await call("PUT", "/admin/tenants/acme", { token, body: { name: "" } })).status,
        400,
      );
      const licences = await call("GET", "/admin/licenses", { token });
      assertEquals(licences.body.names, { acme: "Aceros", beta: "Beta" });

      // ── Its members ──────────────────────────────────────────────────────────
      const at = "/admin/tenants/acme";
      const join = (userId: string, role: string) =>
        call("POST", `${at}/members`, { token, body: { userId, role } });
      assertEquals((await join(carla.id, "owner")).status, 201);
      assertEquals((await join(otto.id, "member")).status, 201);
      const first = (await call("GET", `${at}/members?limit=1&count=1`, { token })).body;
      const second = (await call("GET", `${at}/members?limit=1&skip=1&count=1`, { token })).body;
      assertEquals([first.count, first.results.length, second.results.length], [2, 1, 1]);
      assertEquals([first, second].map((p) => p.results[0].username).sort(), ["carla", "otto"]);
      const demoted = await call("PUT", `${at}/members/${carla.id}`, {
        token,
        body: { role: "member" },
      });
      assertEquals([demoted.status, demoted.body.error], [409, "This is the tenant's last owner."]);
      const raised = await call("PUT", `${at}/members/${otto.id}`, {
        token,
        body: { role: "owner" },
      });
      assertEquals([raised.status, raised.body.role], [200, "owner"], raised.text);

      // ── Invitations ──────────────────────────────────────────────────────────
      const invited = await call("POST", `${at}/invitations`, {
        token,
        body: { email: "vera@example.test", role: "member" },
      });
      assertEquals(invited.status, 202, invited.text);
      const waiting = (await call("GET", `${at}/invitations`, { token })).body.results;
      assertEquals([waiting.length, waiting[0].email, waiting[0].invitedBy], [
        1,
        "vera@example.test",
        `user:${team.id}`,
      ]);
      const other = `/admin/tenants/beta/invitations/${invited.body.invitationId}`;
      assertEquals((await call("DELETE", other, { token })).status, 404);
      const withdrawn = `${at}/invitations/${invited.body.invitationId}`;
      assertEquals((await call("DELETE", withdrawn, { token })).status, 200);
      assertEquals((await call("GET", `${at}/invitations`, { token })).body.results, []);

      // ── Who gets in ──────────────────────────────────────────────────────────
      const writes = [
        ["POST", "/admin/tenants", { tenantId: "x", name: "X" }],
        ["PUT", at, { status: "suspended" }],
        ["POST", `${at}/members`, { userId: vera.id }],
        ["PUT", `${at}/members/${otto.id}`, { role: "member" }],
        ["DELETE", `${at}/members/${otto.id}`],
        ["POST", `${at}/invitations`, { email: "a@example.test" }],
        ["POST", `${at}/erase`, { name: "Aceros" }],
      ] as const;
      // Who only reads; and carla, who owns the customer: that is a role in it, not one of the operator.
      for (const person of [vera, carla]) {
        for (const [method, path, body] of writes) {
          const r = await call(method, path, { token: person.token, body });
          assertEquals([r.status, r.body.code], [403, 119], `${method} ${path}`);
        }
      }
      assertEquals((await call("GET", at, { token: carla.token })).status, 403);

      // ── Whom to add: by name or email, and nothing else is asked about them ──
      await lab.role("people", ["users:read"], otto.id);
      const who = (query: string) => call("GET", `/admin/users?${query}`, { token: otto.token });
      const found = await who("q=CARL&count=1&limit=5&order=username");
      assertEquals([found.body.count, found.body.results.map((u: any) => u.username)], [1, [
        "carla",
      ]], found.text);
      assertEquals((await who("q=.*&count=1")).body.count, 0);
      for (
        const query of [
          `where=${encodeURIComponent('{"authData":{"$exists":true}}')}`,
          `where=${
            encodeURIComponent(
              '{"objectId":{"$select":{"key":"tenantId","query":{"className":"_Tenant","where":{}}}}}',
            )
          }`,
          "include=roles",
          "keys=sessionToken",
          "order=authData",
        ]
      ) assertEquals((await who(query)).status, 400, query);

      // ── Usage ────────────────────────────────────────────────────────────────
      for (const [person, tenant, times] of [[carla, "acme", 3], [otto, "acme", 1]] as const) {
        for (let i = 0; i < times; i++) {
          await call("GET", "/users/me", {
            token: person.token,
            headers: { "Zen-Tenant-Id": tenant },
          });
        }
      }
      const usage = (await call("GET", "/admin/usage?by=tenantId", { token })).body;
      assertEquals(usage.names, { acme: "Aceros" });
      assertEquals(usage.byTenant.acme.ok, 4, JSON.stringify(usage));
      assertEquals([usage.bySubject, usage.byDay], [undefined, undefined]);
      assertEquals((await call("GET", "/admin/usage?by=password", { token })).status, 400);
      const month = usage.month;
      const all = await call("GET", `/admin/usage.csv?month=${month}`, { token });
      assert(all.text.includes(",'-,"), all.text);
      const own = await call("GET", `/admin/usage.csv?month=${month}&tenantId=acme`, { token });
      const lines = own.text.trim().split("\n");
      assertEquals(lines.slice(1).every((l) => l.split(",")[1] === "acme"), true, own.text);
      assert(lines.length > 1);
      assert(own.headers.get("content-disposition")!.includes(`usage-acme-${month}.csv`));

      // ── Suspending and erasing are two steps ─────────────────────────────────
      for (const [person, tenant] of [[carla, "acme"]] as const) {
        const made = await call("POST", "/zen/cms/types", {
          master: true,
          body: { name: "note", label: "Note", fields: [{ name: "t", type: "String" }] },
        });
        assertEquals(made.status < 300, true, made.text);
        const entry = await call("POST", "/zen/cms/entries", {
          token: person.token,
          headers: { "Zen-Tenant-Id": tenant },
          body: { type: "note", fields: { t: "hola" } },
        });
        assertEquals(entry.status, 201, entry.text);
      }
      const erase = (body: unknown) => call("POST", `${at}/erase`, { token, body });
      assertEquals((await erase({ name: "Aceros" })).status, 409);
      assertEquals(
        (await call("PUT", at, { token, body: { status: "suspended" } })).body.status,
        "suspended",
      );
      assertEquals((await erase({ name: "aceros" })).status, 400);
      assertEquals((await erase({})).status, 400);
      assertEquals((await call("GET", at, { token })).status, 200);
      const gone = await erase({ name: "Aceros" });
      assertEquals([gone.status, gone.body.erased._CmsEntry, gone.body.members], [200, 1, 2]);
      assertEquals((await call("GET", at, { token })).status, 404);
      assertEquals((await erase({ name: "Aceros" })).status, 404);
      assertEquals(await lab.db.collection("_CmsEntry").countDocuments({ tenantId: "acme" }), 0);
      const left = (await call("GET", "/admin/licenses", { token })).body.results;
      assertEquals(left.map((l: any) => [l.tenantId, l.status]), [
        ["acme", "revoked"],
        ["beta", "active"],
      ]);
      // What it used is still what has to be billed.
      assertEquals((await call("GET", "/admin/usage", { token })).body.byTenant.acme.ok >= 4, true);
    } finally {
      MICRO_APPS.clear();
      await lab.close();
    }
  },
});

Deno.test({
  name:
    "subscriptions: by the permissions of the licences, never twice, cancelled at the period's end",
  ...opts,
  fn: async () => {
    const lab = await adminLab("subs", { features: { admin: true, saas: true } });
    const { call } = lab;
    try {
      const money = await lab.signup("money"), vera = await lab.signup("vera");
      const carla = await lab.signup("carla");
      await lab.role("billing", [], money.id);
      await lab.role("viewer", ["*:read"], vera.id);
      const token = money.token;
      const base = "/admin/billing/subscriptions";

      // Without Stripe's key the list says so, and nothing pretends to work.
      const off = await call("GET", base, { token });
      assertEquals([off.status, off.body.configured, off.body.results], [200, false, []]);
      const asked = { userId: carla.id, priceId: "price_team" };
      assertEquals((await call("POST", base, { token, body: asked })).status, 503);
      assertEquals((await call("GET", "/admin/billing/prices", { token })).status, 503);

      const double = stripe();
      lab.engine.billing.useAdapter(
        createStripeAdapter("sk_test_not_a_key", { fetch: double.fetch }),
      );
      const prices = (await call("GET", "/admin/billing/prices", { token })).body.results;
      assertEquals(prices.map((p: any) => [p.id, p.name, p.amount, p.currency]), [
        ["price_team", "Team", 2900, "EUR"],
        ["price_pro", "Pro", 5900, "EUR"],
      ]);

      // Who may.
      const people = await call("GET", "/admin/billing/people?q=carl", { token });
      assertEquals(people.body.results, [
        { objectId: carla.id, username: "carla", email: "carla@example.test" },
      ]);
      assertEquals(
        (await call("GET", "/admin/billing/people?q=carl", { token: vera.token })).status,
        403,
      );
      for (const person of [vera, carla]) {
        const r = await call("POST", base, { token: person.token, body: asked });
        assertEquals(r.status, 403, r.text);
      }
      assertEquals((await call("GET", base, { token: carla.token })).status, 403);
      assertEquals(double.calls.length, 1);

      const nobody = await call("POST", base, { token, body: { ...asked, userId: "nobody" } });
      assertEquals(nobody.status, 404);
      const wrong = await call("POST", base, { token, body: { ...asked, trialDays: 1.5 } });
      assertEquals(wrong.status, 400);
      const refused = await call("POST", base, { token, body: { ...asked, priceId: "nope" } });
      assertEquals([refused.status, refused.body.error], [400, "No such price."]);
      const made = await call("POST", base, { token, body: asked });
      assertEquals([made.status, made.body.status], [201, "active"], made.text);
      const again = await call("POST", base, { token, body: asked });
      assertEquals([again.status, again.body.code], [409, 137]);
      // One customer at Stripe for each person, however many tries.
      assertEquals(double.calls.filter((c) => c.startsWith("POST /v1/customers")).length, 1);

      const list = (await call("GET", `${base}?count=1`, { token: vera.token })).body;
      assertEquals([list.count, list.results[0].status, list.names], [1, "active", {
        [carla.id]: "carla",
      }]);
      const id = list.results[0].subscriptionId;
      const bills = await call("GET", `${base}/${id}/invoices`, { token });
      assertEquals(bills.body.results.map((i: any) => [i.status, i.amountPaid]), [["paid", 2900]]);
      assertEquals((await call("GET", `${base}/sub_other/invoices`, { token })).status, 404);

      // Another price: one instead of the other, and with a card that says no, the one there was.
      const toPrice = (priceId: unknown, as = token, sub = id) =>
        call("POST", `${base}/${sub}/price`, { token: as, body: { priceId } });
      assertEquals((await toPrice("price_pro", vera.token)).status, 403);
      assertEquals((await toPrice(7)).status, 400);
      assertEquals((await toPrice("price_pro", token, "sub_other")).status, 404);
      assertEquals((await toPrice("price_team")).status, 409);
      const now = async () => (await call("GET", base, { token })).body.results[0].priceIds;
      assertEquals((await toPrice("price_declined")).status, 402);
      assertEquals(await now(), ["price_team"]);
      const moved = await toPrice("price_pro");
      assertEquals([moved.status, moved.body.status], [200, "active"], moved.text);
      assertEquals(await now(), ["price_pro"]);

      // Money back: with its own permission, once however many clicks, and never more than was paid.
      const back = (body: unknown, as = token, invoice = "in_1") =>
        call("POST", `${base}/${id}/invoices/${invoice}/refund`, { token: as, body });
      const closer = await lab.signup("closer");
      await lab.role("sellers", ["licenses:*"], closer.id);
      for (const who of [vera, closer]) {
        assertEquals((await back({ amount: 900, refunded: 0 }, who.token)).status, 403);
      }
      for (
        const body of [{}, { amount: 900 }, { amount: 0, refunded: 0 }, {
          amount: 1.5,
          refunded: 0,
        }, {
          amount: 2901,
          refunded: 0,
        }]
      ) assertEquals((await back(body)).status, 400, JSON.stringify(body));
      assertEquals((await back({ amount: 1, refunded: 0 }, token, "in_other")).status, 404);
      const clicks = await Promise.all([1, 2, 3].map(() => back({ amount: 900, refunded: 0 })));
      assertEquals(clicks.map((r) => r.status).sort(), [200, 409, 409]);
      assertEquals(double.calls.filter((c) => c.startsWith("POST /v1/credit_notes")).length, 1);
      assertEquals((await back({ amount: 2001, refunded: 900 })).status, 400);
      assertEquals((await back({ amount: 2000, refunded: 900 })).body.amountRefunded, 2900);

      assertEquals(
        (await call("POST", `${base}/${id}/cancel`, { token: vera.token })).status,
        403,
      );
      assertEquals((await call("POST", `${base}/sub_other/cancel`, { token })).status, 404);
      const ended = await call("POST", `${base}/${id}/cancel`, { token });
      assertEquals([ended.status, ended.body.status], [200, "active"], ended.text);
      assert(double.calls.at(-1)!.includes("cancel_at_period_end=true"));
      const after = (await call("GET", `${base}?status=active`, { token })).body.results;
      assertEquals(after.map((s: any) => s.cancelAtPeriodEnd), [true]);
    } finally {
      await lab.close();
    }
  },
});

Deno.test({
  name: "subscriptions: two at once, on two replicas, charge a person once",
  ...opts,
  fn: async () => {
    const lab = await adminLab("twice", { features: { admin: true, saas: true } });
    try {
      const money = await lab.signup("money"), carla = await lab.signup("carla");
      await lab.role("billing", [], money.id);
      const token = money.token, base = "/admin/billing/subscriptions";
      const other = await lab.replica();
      const double = stripe(150);
      for (const engine of [lab.engine, other.engine]) {
        engine.billing.useAdapter(
          createStripeAdapter("sk_test_not_a_key", { fetch: double.fetch }),
        );
      }
      const made = (what: string) =>
        double.calls.filter((c) => c.startsWith(`POST ${what}`)).length;
      const ask = (call: typeof lab.call, priceId = "price_team") =>
        call("POST", base, { token, body: { userId: carla.id, priceId } });

      const all = await Promise.all(
        [lab.call, other.call, lab.call, other.call].map((c) => ask(c)),
      );
      assertEquals(
        all.map((r) => r.status).sort(),
        [201, 409, 409, 409],
        all.map((r) => r.text).join("\n"),
      );
      assertEquals([made("/v1/customers"), made("/v1/subscriptions")], [1, 1]);

      // A refusal by Stripe gives the turn back at once.
      for (let i = 0; i < 2; i++) assertEquals((await ask(other.call, "nope")).status, 400);

      // The process died after Stripe subscribed them and before it was written down: Stripe is asked.
      await lab.db.collection("_BillingSubscription").deleteMany({});
      const before = made("/v1/subscriptions");
      const again = await ask(other.call);
      assertEquals([again.status, again.body.code], [409, 137], again.text);
      assertEquals(made("/v1/subscriptions"), before);
      const { results } = (await lab.call("GET", base, { token })).body;
      assertEquals(results.map((r: any) => [r.userId, r.status]), [[carla.id, "active"]]);
    } finally {
      await lab.close();
    }
  },
});

Deno.test({
  name: "licenses: one follows the subscription that pays for it, and says how many people fit",
  ...opts,
  fn: async () => {
    const lab = await adminLab("paid", {
      features: { admin: true, multiTenant: true, licenses: true, saas: true },
    });
    const { call } = lab;
    MICRO_APPS.clear();
    try {
      lab.engine.licenses.defineApp({ id: "shop", plans: { team: { maxMembers: 1 } } });
      const money = await lab.signup("money"), carla = await lab.signup("carla");
      const omar = await lab.signup("omar");
      await lab.role("sellers", ["licenses:*", "tenants:*"], money.id);
      const token = money.token;
      lab.engine.billing.useAdapter(
        createStripeAdapter("sk_test_not_a_key", {
          fetch: stripe().fetch,
          webhookSecrets: ["whsec_x"],
        }),
      );
      await call("POST", "/admin/tenants", { token, body: { tenantId: "acme", name: "Acme" } });
      await call("POST", "/admin/billing/subscriptions", {
        token,
        body: { userId: carla.id, priceId: "price_team" },
      });
      const [sub] = (await call("GET", "/admin/billing/subscriptions", { token })).body.results;
      const made = await call("POST", "/admin/licenses", {
        token,
        body: { tenantId: "acme", app: "shop", plan: "team", subscriptionId: sub.subscriptionId },
      });
      assertEquals([made.status, made.body.expiresAt], [201, sub.currentPeriodEnd], made.text);
      const byHand = await call("PUT", `/admin/licenses/${made.body.objectId}`, {
        token,
        body: { expiresAt: "2099-01-01" },
      });
      assertEquals(byHand.status, 400);

      // Three months are paid, and then a charge fails.
      const now = Math.floor(Date.now() / 1000);
      const event = async (status: string, start: number, end: number, n: number) => {
        const body = JSON.stringify({
          id: `evt_${n}`,
          type: "customer.subscription.updated",
          created: now + n,
          data: {
            object: {
              id: sub.subscriptionId,
              customer: "cus_1",
              status,
              items: { data: [{ current_period_start: start, current_period_end: end }] },
            },
          },
        });
        const res = await lab.engine.billing.handleWebhook(
          body,
          await signStripePayload(body, "whsec_x"),
        );
        assertEquals(res.status, 200);
        const { results } = (await call("GET", "/admin/licenses", { token })).body;
        return Date.parse(results[0].expiresAt) / 1000;
      };
      assertEquals(await event("active", now, now + 7_776_000, 1), now + 7_776_000);
      assertEquals(await event("past_due", now + 60, now + 7_776_000, 2), now + 60);

      const add = async (userId: string) =>
        (await call("POST", "/admin/tenants/acme/members", { token, body: { userId } })).status;
      const both = await Promise.all([add(carla.id), add(omar.id)]);
      assertEquals(both.sort(), [201, 403]);
    } finally {
      MICRO_APPS.clear();
      await lab.close();
    }
  },
});
