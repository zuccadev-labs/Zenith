/**
 * What the operator's team does towards its people through `/admin`, on MongoDB and with people who sign in through
 * engine-auth: automations and workflows, push campaigns, the community and the workspaces, each by its permission.
 */
import { assert, assertEquals, assertFalse } from "@std/assert";
import { fakeEnginePush } from "../unit/_fake_engine_push.ts";
import { adminLab, MISSING, type Person } from "./_admin_lab.ts";

const wait = async (what: () => Promise<boolean>) => {
  for (let i = 0; i < 100; i++) {
    if (await what()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("it never happened");
};

Deno.test({
  name: "admin engage: automations, workflows, push, community and workspaces, by permission",
  ignore: MISSING,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async (t) => {
    const daemon = await fakeEnginePush();
    const lab = await adminLab("engage", {
      features: { admin: true, workflow: true, push: true },
      enginePush: { socket: daemon.path },
      rateLimit: { requestsPerMinute: 10_000 },
    });
    const { call, asMaster, signup, role, engine } = lab;
    try {
      const ana = await signup("ana"), vera = await signup("vera"), nadia = await signup("nadia");
      const root = await signup("root");
      await role("admin", [], ana.id);
      await role("viewer", [], vera.id);
      await role("superadmin", [], root.id);
      const as = (who: Person) => (method: string, path: string, body?: unknown) =>
        call(method, path, { token: who.token, body });
      const admin = as(ana), viewer = as(vera), outsider = as(nadia);
      const ok = async (r: ReturnType<typeof admin>, status = 200) => {
        const a = await r;
        assertEquals(a.status, status, a.text);
        return a.body;
      };

      await t.step("without the permission nothing is read nor done, piece by piece", async () => {
        const writes: [string, string, unknown?][] = [
          ["POST", "/admin/automations", {}],
          ["PUT", "/admin/automations/x", { isActive: false }],
          ["DELETE", "/admin/automations/x"],
          ["PUT", "/admin/workflows/x", { enabled: false }],
          ["POST", "/admin/workflows/x/run"],
          ["POST", "/admin/workflows/x/runs/y/retry"],
          ["GET", "/admin/push/reach?everyone=1"],
          ["POST", "/admin/push", { message: "x", everyone: true, requestId: "1" }],
          ["DELETE", "/admin/push/x"],
          ["PUT", "/admin/community/posts/x", { status: "archived" }],
          ["DELETE", "/admin/community/posts/x"],
          ["PUT", "/admin/community/threads/x", { closed: true }],
          ["DELETE", "/admin/community/threads/x"],
          ["DELETE", "/admin/community/replies/x"],
          ["POST", "/admin/community/categories", { name: "x" }],
          ["PUT", `/admin/community/premium/${nadia.id}`, {}],
          ["POST", "/admin/workspaces/w/members", { userId: nadia.id, role: "admin" }],
          ["DELETE", "/admin/workspaces/members/x"],
        ];
        for (const [method, path, body] of writes) {
          for (const who of [viewer, outsider]) {
            const r = await who(method, path, body);
            assertEquals(r.status, 403, `${method} ${path}: ${r.text}`);
          }
        }
        for (
          const path of ["automations", "workflows", "push", "community/threads", "workspaces"]
        ) {
          assertEquals((await outsider("GET", `/admin/${path}`)).status, 403);
          assertEquals((await viewer("GET", `/admin/${path}`)).status, 200);
        }
      });

      await t.step("an automation of the CRM is made, runs, and is not a way to more", async () => {
        const lead = {
          name: "Big deals",
          about: "deal",
          when: "updated",
          conditions: [{ field: "stage", op: "eq", value: "won" }],
          actions: [
            { type: "create_task", title: "Thank the customer", assignTo: ana.id },
            { type: "send_notification", userId: ana.id, title: "Won", body: "An opportunity" },
          ],
        };
        const made = await ok(admin("POST", "/admin/automations", lead), 201);
        assertEquals(made.editable, true);
        assertEquals(made.conditions, lead.conditions);
        assertEquals(made.actions, lead.actions);
        const refused = [
          { ...lead, actions: [{ type: "send_webhook", url: "https://example.test" }] },
          { ...lead, actions: [{ type: "update_record", className: "_Role" }] },
          { ...lead, actions: [{ type: "create_task", title: "x", targetClassName: "_User" }] },
          { ...lead, about: "employee" },
          { ...lead, trigger: { event: "*" } },
          { ...lead, conditions: [{ field: "owner", op: "eq", value: "x" }] },
          { ...lead, conditions: [{ field: "changes.stage", op: "eq", value: "x" }] },
          { ...lead, conditions: [{ field: "stage", op: "neq", value: "won" }] },
          {
            ...lead,
            actions: [{ type: "send_notification", userId: nadia.id, title: "x", body: "x" }],
          },
        ];
        for (const body of refused) {
          const r = await admin("POST", "/admin/automations", body);
          assertEquals(r.status, 400, `${JSON.stringify(body)}: ${r.text}`);
        }
        // Who writes one sees the CRM.
        await asMaster("POST", "/classes/_Role", {
          name: "robots",
          permissions: ["automation:manage"],
          ACL: {},
        });
        await role("robots", [], nadia.id);
        assertEquals((await outsider("POST", "/admin/automations", lead)).status, 403);

        const deal = await ok(
          admin("POST", "/admin/crm/deals", {
            title: "Steel",
            stage: "proposal",
          }),
          201,
        );
        await ok(admin("PUT", `/admin/crm/deals/${deal.objectId}`, { stage: "won" }));
        const tasks = () =>
          lab.db.collection("Task").find({ title: "Thank the customer" }).toArray();
        await wait(async () => (await tasks()).length === 1);
        const told = await lab.db.collection("Notification").findOne({ title: "Won" });
        const [task] = await tasks();
        for (const x of [task, told]) {
          assertEquals([x?.targetClassName, x?.targetId], ["Deal", deal.objectId]);
        }
        const runs = `/admin/automations/${made.objectId}/runs`;
        await wait(async () => (await ok(viewer("GET", runs))).count === 1);
        assertEquals((await ok(viewer("GET", runs))).results[0].status, "success");

        // One made with the master key: turned on and off, and no more; what it holds is not told.
        const strong = await asMaster("POST", "/zen/automation/rules", {
          name: "Tell the ERP",
          trigger: { event: "Deal.*" },
          actions: [{
            type: "send_webhook",
            params: { url: "https://erp.example.test/hook?token=s3cretvalue" },
          }],
        });
        const at = `/admin/automations/${strong.objectId}`;
        const seen = await admin("GET", at);
        assertEquals([seen.body.editable, seen.body.steps], [false, ["send_webhook"]]);
        assertFalse(seen.text.includes("s3cretvalue") || seen.text.includes("example.test"));
        assertEquals((await admin("PUT", at, { name: "Mine" })).status, 403);
        assertEquals((await admin("PUT", at, { ...lead })).status, 403);
        assertEquals((await admin("DELETE", at)).status, 403);
        assertEquals((await ok(admin("PUT", at, { isActive: false }))).isActive, false);
        await ok(admin("DELETE", `/admin/automations/${made.objectId}`));
      });

      await t.step("a workflow is turned on and off, run by hand and tried again", async () => {
        let broken = true;
        engine.cloud.define("nightly", () => {
          if (broken) throw new Error("no: https://u:hunter2pass@db.example.test/x");
          return 1;
        });
        const step = { type: "cloud-function", config: { function: "nightly" } };
        await asMaster("POST", "/workflows", {
          name: "nightly",
          trigger: { type: "manual" },
          retry: { maxAttempts: 1 },
          actions: [step, {
            type: "http",
            config: { url: "https://x.example.test/?key=abcdefgh1", headers: { a: "b" } },
            when: { field: "input.never", op: "is", value: true },
          }],
        });
        await asMaster("POST", "/workflows", {
          name: "onOrder",
          trigger: { type: "event", eventName: "Order.created" },
          actions: [step],
        });
        const list = await admin("GET", "/admin/workflows");
        assertEquals(list.body.results.map((w: any) => [w.name, w.runnable]), [
          ["nightly", true],
          ["onOrder", false],
        ]);
        assertFalse(list.text.includes("example.test"));
        assertEquals((await admin("POST", "/admin/workflows/onOrder/run")).status, 409);

        const failed = await admin("POST", "/admin/workflows/nightly/run");
        assertEquals([failed.status, failed.body.status], [200, "failed"], failed.text);
        assertEquals(failed.body.stoppedAt, { step: 1, action: "cloud-function" });
        assert(failed.body.error.startsWith("no: "), failed.body.error);
        assertFalse(failed.text.includes("hunter2pass"));
        broken = false;
        const again = await ok(
          admin("POST", `/admin/workflows/nightly/runs/${failed.body.objectId}/retry`),
        );
        assertEquals(again.status, "succeeded");
        assertEquals((await ok(viewer("GET", "/admin/workflows/nightly/runs"))).count, 1);
        const off = await ok(admin("PUT", "/admin/workflows/nightly", { enabled: false }));
        assertEquals([off.enabled, off.runnable], [false, false]);
        assertEquals((await admin("PUT", "/admin/workflows/nightly", { actions: [] })).status, 400);
        assertEquals((await admin("POST", "/admin/workflows/nightly/run")).status, 403);
      });

      await t.step("a push goes once, to whom it says", async () => {
        for (const [i, city] of ["Vigo", "Vigo", "Lugo"].entries()) {
          await asMaster("POST", "/classes/_Installation", {
            installationId: `inst-${i}`,
            deviceType: "android",
            pushType: "fcm",
            deviceToken: `device-token-${i}`,
            city,
          });
        }
        const { objectId } = await asMaster("POST", "/push_audiences", {
          name: "People in Vigo",
          query: { city: "Vigo" },
        });
        assertEquals((await ok(admin("GET", "/admin/push/reach?everyone=1"))).devices, 3);
        assertEquals(
          (await ok(admin("GET", `/admin/push/reach?audienceId=${objectId}`))).devices,
          2,
        );
        const audiences = await viewer("GET", "/admin/push/audiences");
        assertEquals(audiences.body.results, [{ objectId, name: "People in Vigo" }]);

        const campaign = { title: "Hello", message: "We open on Sunday", requestId: "one" };
        assertEquals((await admin("POST", "/admin/push", campaign)).status, 400);
        for (const more of [{ where: {} }, { channels: ["a"] }, { audienceId: objectId }]) {
          const r = await admin("POST", "/admin/push", { ...campaign, everyone: true, ...more });
          assertEquals(r.status, 400, r.text);
        }
        const both = await Promise.all(
          [1, 2].map(() => admin("POST", "/admin/push", { ...campaign, audienceId: objectId })),
        );
        assertEquals(both.map((r) => r.status).sort(), [201, 409]);
        const list = await ok(viewer("GET", "/admin/push"));
        assertEquals([list.count, list.available], [1, true]);
        const [p] = list.results;
        assertEquals([p.title, p.message, p.to, p.audience, p.numSent, p.status], [
          "Hello",
          "We open on Sunday",
          "audience",
          "People in Vigo",
          2,
          "succeeded",
        ]);
        const later = await ok(
          admin("POST", "/admin/push", {
            message: "Later",
            everyone: true,
            requestId: "two",
            sendAt: new Date(Date.now() + 3_600_000).toISOString(),
          }),
          201,
        );
        assertEquals(later.status, "scheduled");
        await ok(admin("DELETE", `/admin/push/${later.objectId}`));
        assertEquals((await admin("DELETE", `/admin/push/${p.objectId}`)).status, 409);
      });

      await t.step(
        "the blog and the forum are moderated, drafts and private ones too",
        async () => {
          const user = as(vera);
          const post = await ok(
            user("POST", "/zen/blog/posts", {
              title: "My draft",
              body: { type: "doc", content: [{ type: "text", text: "Hello there" }] },
            }),
            201,
          );
          const posts = await ok(admin("GET", "/admin/community/posts?q=draft&status=draft"));
          assertEquals([posts.count, posts.names._User[vera.id]], [1, "vera"]);
          const at = `/admin/community/posts/${post.objectId}`;
          assertEquals((await ok(admin("GET", at))).text, "Hello there");
          assertEquals((await admin("PUT", at, { title: "Changed" })).status, 400);
          assertEquals((await ok(admin("PUT", at, { status: "archived" }))).status, "archived");
          await ok(admin("DELETE", at));

          const cat = await ok(
            admin("POST", "/admin/community/categories", { name: "Help" }),
            201,
          );
          const thread = await ok(
            user("POST", "/zen/forum/threads", {
              title: "How?",
              categoryId: cat.objectId,
              bodyText: "Tell me",
            }),
            201,
          );
          const replies = `/zen/forum/threads/${thread.objectId}/replies`;
          const [first] = [
            await ok(user("POST", replies, { body: {}, bodyText: "one" }), 201),
            await ok(user("POST", replies, { body: {}, bodyText: "two" }), 201),
          ];
          await ok(
            admin("PUT", `/admin/community/categories/${cat.objectId}`, { isPrivate: true }),
          );
          const threads = await ok(admin("GET", "/admin/community/threads"));
          assertEquals(threads.count, 1);
          assertEquals(threads.names.ForumCategory[cat.objectId], "Help");
          const here = `/admin/community/threads/${thread.objectId}`;
          const page = await ok(admin("GET", `${here}/replies?limit=1&skip=1`));
          assertEquals([page.count, page.results.map((r: any) => r.text)], [2, ["two"]]);

          await ok(
            admin("PUT", `/admin/community/categories/${cat.objectId}`, { isPrivate: false }),
          );
          await ok(user("POST", `/zen/forum/replies/${first.objectId}/accept`));
          const closed = await ok(admin("PUT", here, { closed: true, isPinned: true }));
          assertEquals([closed.closed, closed.isPinned, closed.solved], [true, true, true]);
          assertEquals((await user("POST", replies, { body: {}, bodyText: "x" })).status, 403);
          await ok(admin("PUT", here, { closed: false }));
          assertEquals((await ok(admin("GET", "/admin/community/threads?state=solved"))).count, 1);
          await ok(admin("DELETE", `/admin/community/replies/${first.objectId}`));
          assertEquals((await ok(admin("GET", here))).replyCount, 1);
          await ok(admin("DELETE", here));
          assertEquals(await lab.db.collection("ForumReply").countDocuments(), 0);

          await ok(admin("PUT", `/admin/community/premium/${vera.id}`, { note: "Press" }));
          const premium = await ok(viewer("GET", "/admin/community/premium"));
          assertEquals([premium.count, premium.names._User[vera.id]], [1, "vera"]);
          assertEquals((await admin("PUT", "/admin/community/premium/nobody", {})).status, 404);
          await ok(admin("DELETE", `/admin/community/premium/${vera.id}`));
        },
      );

      await t.step("a workspace keeps an administrator, whoever asks at once", async () => {
        const at = "/admin/workspaces/sales/members";
        const join = (who: Person, r: string) => admin("POST", at, { userId: who.id, role: r });
        const twice = await Promise.all([join(vera, "admin"), join(vera, "admin")]);
        assertEquals(
          await lab.db.collection("WorkspaceMember").countDocuments(),
          1,
          twice.map((r) => r.text).join(),
        );
        const other = await ok(join(nadia, "admin"), 201);
        const list = await ok(viewer("GET", "/admin/workspaces?q=sal"));
        assertEquals([list.count, list.results], [1, [
          { workspaceId: "sales", members: 2, admins: 2 },
        ]]);
        const members = await ok(viewer("GET", at));
        const mine = members.results.find((m: any) => m.user.objectId === vera.id);
        assertEquals(members.names._User[vera.id], "vera");
        await Promise.all([
          admin("PUT", `/admin/workspaces/members/${mine.objectId}`, { role: "member" }),
          admin("DELETE", `/admin/workspaces/members/${other.objectId}`),
        ]);
        assert((await ok(viewer("GET", "/admin/workspaces"))).results[0].admins >= 1);
        const left = (await ok(viewer("GET", at))).results
          .filter((m: any) => m.role === "admin" && m.status === "active");
        if (left.length === 1) {
          const last = `/admin/workspaces/members/${left[0].objectId}`;
          assertEquals((await admin("DELETE", last)).status, 409);
          assertEquals((await admin("PUT", last, { status: "suspended" })).status, 409);
          assertEquals((await ok(viewer("GET", "/admin/workspaces"))).results[0].admins, 1);
        }
        await asMaster("POST", "/zen/workspace/sales/invitations", {
          email: "new@example.test",
          role: "guest",
        });
        const asked = await viewer("GET", "/admin/workspaces/sales/invitations");
        assertEquals([asked.body.count, asked.body.results[0].email], [1, "new@example.test"]);
        assertFalse(/token/i.test(asked.text), asked.text);
        const invitation = `/admin/workspaces/invitations/${asked.body.results[0].objectId}`;
        await ok(admin("DELETE", invitation));
        assertEquals((await admin("DELETE", invitation)).status, 404);
      });

      await t.step("nobody closes the sessions of somebody who may do more", async () => {
        const list = await admin("GET", `/admin/users/${root.id}/sessions`);
        assertEquals(list.status, 200, list.text);
        const [session] = list.body.results ?? list.body.sessions ?? list.body;
        for (
          const [method, path] of [
            ["POST", `/admin/users/${root.id}/sessions/revoke`],
            ["DELETE", `/admin/users/${root.id}/sessions/${session.sid ?? session.objectId}`],
          ]
        ) assertEquals((await admin(method, path)).status, 403, path);
        assertEquals((await as(root)("GET", "/admin/me")).status, 200);
        // `viewer` sees everything (`*:read`), which `admin` does not.
        assertEquals((await admin("POST", `/admin/users/${vera.id}/sessions/revoke`)).status, 403);
        await ok(admin("POST", `/admin/users/${nadia.id}/sessions/revoke`));
        assertEquals((await outsider("GET", "/admin/automations")).status, 401);
        // The other way round.
        await ok(as(root)("POST", `/admin/users/${ana.id}/sessions/revoke`));
      });
    } finally {
      await lab.close();
      await daemon.close();
    }
  },
});
