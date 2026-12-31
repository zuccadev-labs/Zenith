/**
 * Accounts made, blocked and deleted from `/admin`, on MongoDB and with the real engine-auth: the person sets their own
 * password with the mailed link, a blocked one is out at once and with every key of theirs, and nobody does it to
 * whoever may do more, nor to themselves.
 */
import { assert, assertEquals } from "@std/assert";
import { adminLab, MISSING, type Person } from "./_admin_lab.ts";

Deno.test({
  name: "admin accounts: made with a mailed link, blocked, opened again and deleted",
  ignore: MISSING,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async (t) => {
    const mails: { to: string; subject: string; text?: string }[] = [];
    let mailWorks = true;
    const send = (m: any) => {
      if (!mailWorks) return Promise.reject(new Error("no mail today"));
      mails.push(m);
      return Promise.resolve();
    };
    const lab = await adminLab("accounts", {
      features: { admin: true, multiTenant: true, gdpr: true, compliance: true },
      email: {
        from: "Lumen <no-reply@example.test>",
        adapter: {
          sendMail: send,
          sendPasswordResetEmail: () => Promise.resolve(),
          sendVerificationEmail: () => Promise.resolve(),
        },
      },
      accountLinks: {
        resetPassword: "https://lumen.test/new?token={token}&email={email}",
        verifyEmail: "https://lumen.test/verify?token={token}&email={email}",
      },
    });
    const { call, asMaster, signup, role } = lab;
    try {
      const andres = await signup("andres"), sofia = await signup("sofia");
      const nadia = await signup("nadia"), clerk = await signup("clerk");
      await role("admin", [], andres.id);
      await role("superadmin", [], sofia.id);
      await role("closers", ["users:read", "users:manage"], clerk.id);
      const as = (who: Person) => (method: string, path: string, body?: unknown) =>
        call(method, path, { token: who.token, body });
      const admin = as(andres);
      const password = "la frase que elige rosa";
      const login = (username: string, pass = password) =>
        call("POST", "/login", { body: { username, password: pass } });
      let rosa = "";

      await t.step("the person gets a link and sets a password nobody else has seen", async () => {
        const made = await admin("POST", "/admin/users", { email: "Rosa@Example.test" });
        assertEquals(made.status, 201, made.text);
        assertEquals([made.body.email, made.body.invited, made.body.disabled], [
          "rosa@example.test",
          true,
          false,
        ]);
        rosa = made.body.objectId;
        assertEquals(mails.length, 1);
        assertEquals(mails[0].to, "rosa@example.test");
        const link = new URL(mails[0].text!.match(/https:\S+/)![0]);
        const token = link.searchParams.get("token")!;
        assert(!made.text.includes(token), "the link is only in the mail");
        const set = () =>
          call("POST", "/account/resetPassword", {
            body: { email: link.searchParams.get("email"), token, password },
          });
        assertEquals((await set()).status, 200);
        assertEquals((await set()).status, 400, "once");
        const inside = await login("rosa@example.test");
        assertEquals(inside.status, 200, inside.text);
        assertEquals(inside.body.objectId, rosa);
        const account = (await admin("GET", `/admin/users/${rosa}/account`)).body;
        assertEquals([account.emailVerified, account.disabled, account.provider], [
          true,
          false,
          "local",
        ]);
        assertEquals((await admin("POST", `/admin/users/${rosa}/invite`)).status, 409);
      });

      await t.step("what is wrong is said, and nothing is made", async () => {
        const again = await admin("POST", "/admin/users", { email: "rosa@example.test" });
        assertEquals([again.status, again.body.code], [400, 203]);
        for (const body of [{}, { email: "rosa" }, { email: "x@example.test", username: 7 }]) {
          assertEquals((await admin("POST", "/admin/users", body)).status, 400);
        }
        const name = await admin("POST", "/admin/users", {
          email: "other@example.test",
          username: "nadia",
        });
        assertEquals([name.status, name.body.code], [400, 202]);
        assertEquals((await admin("GET", "/admin/users/nobody/account")).status, 404);
        assertEquals((await admin("DELETE", "/admin/users/nobody")).status, 404);
        assertEquals(
          (await admin("PUT", `/admin/users/${rosa}/account`, { disabled: "yes" })).status,
          400,
        );
      });

      await t.step("a mail that does not leave can be sent again", async () => {
        mailWorks = false;
        const made = await admin("POST", "/admin/users", {
          email: "luis@example.test",
          username: "luis",
        });
        assertEquals([made.status, made.body.invited, made.body.username], [201, false, "luis"]);
        mailWorks = true;
        // engine-auth gives one code a minute, so asking at once is a 429, said and not swallowed.
        assertEquals(
          (await admin("POST", `/admin/users/${made.body.objectId}/invite`)).status,
          429,
        );
        assertEquals((await admin("DELETE", `/admin/users/${made.body.objectId}`)).status, 200);
      });

      await t.step("only with its own permission, never upwards and never on oneself", async () => {
        for (const who of [as(nadia), as(clerk)]) {
          for (
            const [method, path, body] of [
              ["POST", "/admin/users", { email: "z@example.test" }],
              ["PUT", `/admin/users/${rosa}/account`, { disabled: true }],
              ["DELETE", `/admin/users/${rosa}`],
              ["POST", `/admin/users/${rosa}/invite`],
            ] as [string, string, unknown?][]
          ) assertEquals((await who(method, path, body)).status, 403, path);
        }
        assertEquals((await as(clerk)("GET", `/admin/users/${rosa}/account`)).status, 200);
        assertEquals((await as(nadia)("GET", `/admin/users/${rosa}/account`)).status, 403);
        for (const id of [sofia.id, andres.id]) {
          for (
            const r of [
              await admin("PUT", `/admin/users/${id}/account`, { disabled: true }),
              await admin("DELETE", `/admin/users/${id}`),
            ]
          ) assertEquals(r.status, 403, r.text);
        }
        assertEquals((await admin("GET", "/admin/roles?users=0")).status, 200, "still in");
        // The routes they run are the master key's.
        for (
          const [method, path] of [
            ["POST", "/account/users"],
            ["DELETE", `/account/users/${rosa}`],
            ["GET", `/account/users/${rosa}`],
          ]
        ) assertEquals((await as(sofia)(method, path)).status, 403, path);
      });

      await t.step("a blocked person is out, with the keys of their devices", async () => {
        const { sessionToken } = (await login("rosa@example.test")).body;
        const me = () => call("GET", "/users/me", { token: sessionToken });
        assertEquals((await me()).status, 200);
        await asMaster("POST", "/tenants", { tenantId: "acme", name: "Acme" });
        await asMaster("POST", "/tenants/acme/members", { userId: rosa, role: "member" });
        const manager = lab.engine["api-key-manager"]?.();
        assert(manager, "the key manager");
        const { record } = await manager.create({
          appId: lab.appId,
          prefix: "dk",
          env: "live",
          kind: "device",
          scopes: ["functions:invoke:drive-*"],
          name: "laptop",
          createdBy: `user:${rosa}`,
          tenantId: "acme",
          ownerId: rosa,
          device: { name: "laptop", platform: "linux" },
          app: "drive",
          expiresIn: "30d",
        });
        const revoked = async () =>
          !!(await manager.listByApp(lab.appId)).find((k: any) => k.id === record.id).revokedAt;
        assertEquals(await revoked(), false);

        const blocked = await admin("PUT", `/admin/users/${rosa}/account`, { disabled: true });
        assertEquals([blocked.status, blocked.body.disabled], [200, true], blocked.text);
        assert((await me()).status >= 400, "their open session");
        assert((await login("rosa@example.test")).status >= 400, "a new one");
        assertEquals(await revoked(), true);
        assertEquals((await admin("GET", `/admin/users/${rosa}/sessions`)).body.results, []);
        assertEquals((await admin("POST", `/admin/users/${rosa}/invite`)).status, 409);

        const open = await admin("PUT", `/admin/users/${rosa}/account`, { disabled: false });
        assertEquals(open.body.disabled, false);
        assert((await me()).status >= 400, "the old session stays closed");
        assertEquals((await login("rosa@example.test")).status, 200);
        assertEquals(await revoked(), true, "and the key");
      });

      await t.step(
        "a deleted account is gone from both sides, and its address is free",
        async () => {
          const gone = await admin("DELETE", `/admin/users/${rosa}`);
          assertEquals([gone.status, gone.body.user, gone.body.memberships], [200, true, 1]);
          assertEquals((await admin("GET", `/admin/users/${rosa}`)).status, 404);
          assertEquals((await admin("GET", `/admin/users/${rosa}/account`)).status, 404);
          assertEquals((await admin("DELETE", `/admin/users/${rosa}`)).status, 404);
          assert((await login("rosa@example.test")).status >= 400);
          assertEquals(
            (await admin("POST", "/admin/users", { email: "rosa@example.test" })).status,
            201,
          );
        },
      );

      await t.step("deleting the _User row with the master key takes the login too", async () => {
        const nora = await signup("nora");
        const row = `/classes/_User/${nora.id}`;
        assertEquals((await call("GET", "/users/me", { token: nora.token })).status, 200);
        assertEquals((await call("DELETE", row, { token: nora.token })).status >= 400, true);
        assertEquals(
          (await call("GET", "/users/me", { token: nora.token })).status,
          200,
          "refused",
        );
        assertEquals((await asMaster("DELETE", row)).code, undefined);
        assert((await call("GET", "/users/me", { token: nora.token })).status >= 400);
        const again = await admin("POST", "/admin/users", { email: "nora@example.test" });
        assertEquals(again.status, 201, "the address is free: the account is gone");
        assertEquals((await call("DELETE", row, { master: true })).status, 404);
      });

      await t.step(
        "erasing a person takes the login, their rows and files, and is audited",
        async () => {
          const at = `/gdpr/user/${nadia.id}`;
          const put = await call("POST", "/files/cv.txt", {
            token: nadia.token,
            body: "mine",
            headers: { "content-type": "text/plain" },
          });
          assertEquals(put.status, 201, put.text);
          const data = await asMaster("GET", `/gdpr/export/${nadia.id}`);
          assertEquals(data.relatedObjects._File.length, 1);
          assert(!JSON.stringify(data).includes(nadia.token), "an export carries no credential");
          assert((await call("DELETE", at, { token: nadia.token })).status >= 400);
          const gone = await asMaster("DELETE", at);
          assertEquals([gone.files, gone.keptFiles], [1, 0]);
          assert(gone.deletedFrom.includes("_User"), JSON.stringify(gone));
          assert((await call("GET", "/users/me", { token: nadia.token })).status >= 400);
          assertEquals(
            (await call("GET", `/classes/_User/${nadia.id}`, { master: true })).status,
            404,
          );
          assertEquals((await admin("GET", `/admin/users/${nadia.id}/account`)).status, 404);
          // Repeated, as after a failure half way: nothing left, and no error.
          assertEquals((await asMaster("DELETE", at)).files, 0);
          const trail = await asMaster(
            "GET",
            `/classes/_AuditLog?where=${encodeURIComponent('{"action":"user.erased"}')}`,
          );
          assertEquals(trail.results.map((e: any) => e.resourceId), [nadia.id, nadia.id]);
        },
      );
    } finally {
      await lab.close();
    }
  },
});
