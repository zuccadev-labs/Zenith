/**
 * Roles and the audit trail of the operator's team, on MongoDB and with people who sign in through engine-auth: nobody
 * gives a permission they lack, not even one that a role takes from another; the last person who manages roles stays;
 * and what the team does through `/admin` stays signed.
 */
import { assert, assertEquals } from "@std/assert";
import { adminLab, MISSING, type Person } from "./_admin_lab.ts";

const relation = (className: string, objectId: string) => ({
  __op: "AddRelation",
  objects: [{ __type: "Pointer", className, objectId }],
});

Deno.test({
  name:
    "admin people: no escalation through inherited roles, never without administrators, and a signed trail",
  ignore: MISSING,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async (t) => {
    Deno.env.set("AUDIT_SIGNING_KEY", "audit-test-key-0123456789abcdef");
    const lab = await adminLab("people", {
      features: { admin: true, compliance: true, multiTenant: true },
    });
    const { call, asMaster, signup, role } = lab;
    try {
      const andres = await signup("andres");
      const lola = await signup("lola");
      const nadia = await signup("nadia");
      await role("admin", [], andres.id);
      const as = (who: Person) => (method: string, path: string, body?: unknown) =>
        call(method, path, { token: who.token, body });
      const admin = as(andres), outsider = as(nadia);
      const idOf = async (name: string) =>
        (await asMaster(
          "GET",
          `/classes/_Role?where=${encodeURIComponent(JSON.stringify({ name }))}`,
        ))
          .results[0].objectId;
      const give = (name: string, who: Person) =>
        admin("POST", `/admin/roles/${name}/users`, { userId: who.id });
      const trail = async (query = "") => {
        const r = await admin("GET", `/admin/audit?count=1${query}`);
        assertEquals(r.status, 200, r.text);
        return r.body;
      };

      await t.step(
        "a role that takes permissions from another counts with all of them",
        async () => {
          assertEquals(
            (await admin("POST", "/admin/roles", { name: "helpers", permissions: ["users:read"] }))
              .status,
            201,
          );
          assertEquals((await give("helpers", lola)).status, 201);
          // The people of `helpers` become plan managers, which no base role but superadmin is.
          await asMaster("POST", "/classes/_Role", {
            name: "planners",
            permissions: ["plans:manage"],
            ACL: {},
            roles: relation("_Role", await idOf("helpers")),
          });
          for (
            const r of [
              await give("helpers", nadia),
              await admin("PUT", "/admin/roles/helpers", { description: "x" }),
              await admin("DELETE", `/admin/roles/helpers/users/${lola.id}`),
              await admin("DELETE", "/admin/roles/helpers"),
            ]
          ) assertEquals(r.status, 403, r.text);
          const mine = (await admin("GET", `/admin/users/${lola.id}/roles`)).body;
          assertEquals(mine.permissions, ["plans:manage", "users:read"]);
          assertEquals(mine.results.map((r: any) => [r.name, r.manageable]), [["helpers", false]]);

          // And the one listed in superadmin is superadmin.
          await asMaster("POST", "/classes/_Role", { name: "chiefs", permissions: [], ACL: {} });
          await asMaster("PUT", `/classes/_Role/${await idOf("superadmin")}`, {
            roles: relation("_Role", await idOf("chiefs")),
          });
          assertEquals((await give("chiefs", nadia)).status, 403);
          assertEquals((await give("chiefs", andres)).status, 403);
          assertEquals((await give("superadmin", andres)).status, 403);
        },
      );

      await t.step("nobody gives what they lack, to a new role or to one there is", async () => {
        for (const permissions of [["*"], ["plans:manage"], ["*:manage"], ["*:read"]]) {
          for (
            const r of [
              await admin("POST", "/admin/roles", { name: "more", permissions }),
              await admin("PUT", "/admin/roles/viewer", { permissions }),
              await admin("PUT", "/admin/roles/admin", { permissions }),
            ]
          ) assertEquals(r.status, 403, `${permissions}: ${r.text}`);
        }
        for (
          const [method, path, body] of [
            ["GET", "/admin/roles?users=0"],
            ["GET", "/admin/roles/admin/users"],
            ["GET", `/admin/users/${andres.id}/roles`],
            ["GET", `/admin/users/${andres.id}/sessions`],
            ["POST", `/admin/users/${andres.id}/sessions/revoke`],
            ["GET", "/admin/audit"],
            ["POST", "/admin/roles", { name: "mine", permissions: [] }],
            ["POST", "/admin/roles/admin/users", { userId: nadia.id }],
          ] as [string, string, unknown?][]
        ) assertEquals((await outsider(method, path, body)).status, 403, path);
      });

      await t.step("the last person who manages the roles stays, whichever way", async () => {
        const last = async () => {
          for (
            const r of [
              await admin("DELETE", `/admin/roles/admin/users/${andres.id}`),
              await admin("PUT", "/admin/roles/admin", { permissions: ["roles:read"] }),
            ]
          ) assertEquals(r.status, 409, r.text);
          assertEquals((await admin("GET", "/admin/roles?users=0")).status, 200, "still there");
        };
        await last();
        // The role of an account that was deleted does not count.
        await lab.db.collection("_Join:users:_Role").insertOne({
          _id: "gone" as any,
          owningId: await idOf("admin"),
          relatedId: "gone",
        });
        await last();
        const before = (await asMaster("GET", `/classes/_Role/${await idOf("admin")}`)).permissions;
        assert(before.includes("audit:read"), "nothing was lost on the way");

        // One role only for managing the roles: with the other person gone from it, the role can go, not before.
        await admin("POST", "/admin/roles", {
          name: "keepers",
          permissions: ["roles:manage", "roles:read"],
        });
        assertEquals((await give("keepers", nadia)).status, 201);
        const keeper = as(nadia);
        assertEquals((await admin("DELETE", `/admin/roles/admin/users/${andres.id}`)).status, 200);
        assertEquals((await keeper("DELETE", "/admin/roles/keepers")).status, 409);
        assertEquals(
          (await keeper("DELETE", `/admin/roles/keepers/users/${nadia.id}`)).status,
          409,
        );
        // Who holds less cannot make themselves an administrator either.
        assertEquals(
          (await keeper("POST", "/admin/roles/admin/users", { userId: nadia.id })).status,
          403,
        );
        await role("admin", [], andres.id);
        assertEquals((await admin("DELETE", "/admin/roles/keepers")).status, 200);
      });

      await t.step("roles tell how many people they have, and give them by pages", async () => {
        await admin("POST", "/admin/roles", { name: "readers", permissions: ["users:read"] });
        for (const who of [lola, nadia, andres]) await give("readers", who);
        const { roles } = (await admin("GET", "/admin/roles?users=0")).body;
        const readers = roles.find((r: any) => r.name === "readers");
        assertEquals([readers.people, readers.manageable, readers.users], [3, true, undefined]);
        assertEquals(roles.find((r: any) => r.name === "superadmin").manageable, false);
        const page = async (q: string) =>
          (await admin("GET", `/admin/roles/readers/users?count=1${q}`)).body;
        const second = await page("&limit=2&skip=2");
        assertEquals([second.count, second.results.map((u: any) => u.username)], [3, ["nadia"]]);
        assertEquals((await page("&q=LOL")).results, [
          { objectId: lola.id, username: "lola", email: "lola@example.test" },
        ]);
      });

      await t.step("another person's sessions are seen with their device, and closed", async () => {
        const path = `/admin/users/${lola.id}/sessions`;
        const { results } = (await admin("GET", path)).body;
        assertEquals(results.length, 1);
        assert(!JSON.stringify(results).includes(lola.token), "never the token");
        // She is a superadministrator by now, through another role.
        assertEquals((await admin("DELETE", `${path}/${results[0].sid}`)).status, 403);
        await asMaster("PUT", `/classes/_Role/${await idOf("helpers")}`, {
          users: { ...relation("_User", lola.id), __op: "RemoveRelation" },
        });
        assertEquals((await admin("DELETE", `${path}/${results[0].sid}`)).status, 200);
        assertEquals((await call("GET", "/users/me", { token: lola.token })).body.code, 209);
      });

      await t.step("the trail has the changes and the refusals to the team, signed", async () => {
        await admin("POST", "/admin/tenants", { tenantId: "acme", name: "Aceros" });
        const { results, count, names } = await trail("&limit=5");
        assert(count > 20 && results.length === 5);
        const [first] = results;
        assertEquals(
          [
            first.action,
            first.resource,
            first.resourceId,
            first.actor,
            first.check,
            first.metadata,
          ],
          ["POST /admin/tenants", "tenants", "acme", andres.id, "valid", {
            outcome: "success",
            status: 201,
            params: { tenantId: "acme" },
          }],
        );
        assertEquals(first.ipAddress, "198.51.100.42");
        assertEquals(names[andres.id], "andres");
        const [got] = (await trail("&outcome=success&resource=roles&limit=1")).results;
        assertEquals([got.resourceId, got.metadata.params], ["readers", {
          role: "readers",
          userId: andres.id,
        }]);
        // `nadia` is of the team since she got a role: what she was refused before that is not there.
        assertEquals(
          (await trail(`&outcome=denied&actor=${nadia.id}`)).results.map((e: any) => e.action),
          [
            "POST /admin/roles/:role/users",
          ],
        );
        assertEquals((await outsider("POST", "/admin/tenants", { name: "x" })).status, 403);
        assert((await trail("&outcome=denied&resource=roles")).count >= 10);
        assert((await trail("&outcome=failure&resource=roles")).count >= 4);
        const [no] = (await trail("&outcome=denied")).results;
        assertEquals([no.action, no.actor, no.metadata.status], [
          "POST /admin/tenants",
          nadia.id,
          403,
        ]);
        const none = await trail(
          `&from=${encodeURIComponent(new Date(Date.now() + 1000).toISOString())}`,
        );
        assertEquals([none.count, none.results], [0, []]);
        assertEquals((await admin("GET", "/admin/audit?from=yesterday")).status, 400);
        assert(!(await trail("&limit=100")).results.some((e: any) => e.action.startsWith("GET")));
      });

      await t.step("an entry that was changed says so", async () => {
        const log = lab.db.collection("_AuditLog");
        const [entry] = (await trail("&limit=1")).results;
        const where = { _id: entry.objectId };
        await log.updateOne(where, { $set: { "metadata.outcome": "failure" } });
        assertEquals((await trail("&limit=1")).results[0].check, "altered");
        await log.updateOne(where, { $set: { "metadata.outcome": entry.metadata.outcome } });
        assertEquals((await trail("&limit=1")).results[0].check, "valid");
        // Without the key of the environment, what another process signed is not called false.
        Deno.env.delete("AUDIT_SIGNING_KEY");
        assertEquals((await trail("&limit=1")).results[0].check, "unknown");
      });
    } finally {
      Deno.env.delete("AUDIT_SIGNING_KEY");
      await lab.close();
    }
  },
});
