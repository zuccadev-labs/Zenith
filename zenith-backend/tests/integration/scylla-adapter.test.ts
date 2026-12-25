/**
 * The ScyllaDB adapter against a real node: Parse Dates and timestamps, GeoPoints and geo queries, Relations in their
 * join tables (written as the CRUD writes them and as a trait does with AddRelation/RemoveRelation, read as the CRUD
 * resolves `$relatedTo`) and the compare-and-set of updateIf. Needs ZENITH_TEST_SCYLLA (`host:port`); each run uses
 * a keyspace of its own and drops it.
 *
 *   docker run -d --name zenith-scylla-e2e -p 127.0.0.1:9042:9042 scylladb/scylla --smp 1 --developer-mode 1
 *   ZENITH_TEST_SCYLLA=127.0.0.1:9042 deno test -A --no-check tests/integration/scylla-adapter.test.ts
 */
import { assert, assertEquals, assertInstanceOf, assertRejects } from "@std/assert";
import cassandra from "cassandra-driver";
import { createScyllaAdapter } from "../../src/adapters/database/scylla.adapter.ts";
import { createDb } from "../../src/traits/db/db.trait.ts";
import { forClient, joinClass, relationOps } from "../../src/traits/rest/crud.guard.ts";

const SCYLLA = Deno.env.get("ZENITH_TEST_SCYLLA");

const ISO = "2026-03-01T10:00:00.000Z";
const geo = (latitude: number, longitude: number) => ({ __type: "GeoPoint", latitude, longitude });
const pointer = (className: string, objectId: string) => ({
  __type: "Pointer",
  className,
  objectId,
});

Deno.test({
  name: "scylla adapter (real node): dates, GeoPoints, geo queries, relations and updateIf",
  ignore: !SCYLLA,
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async (t) => {
    const [host, port] = SCYLLA!.split(":");
    const keyspace = `zenith_it_${Date.now()}`;
    const admin = new cassandra.Client({
      contactPoints: [host],
      protocolOptions: { port: Number(port || 9042) },
      localDataCenter: "datacenter1",
    });
    await admin.connect();
    // NetworkTopologyStrategy: keyspaces with tablets (the default since ScyllaDB 2025) refuse SimpleStrategy.
    await admin.execute(
      `CREATE KEYSPACE ${keyspace} WITH replication = {'class': 'NetworkTopologyStrategy', 'replication_factor': 1}`,
    );
    const client = new cassandra.Client({
      contactPoints: [host],
      protocolOptions: { port: Number(port || 9042) },
      localDataCenter: "datacenter1",
      keyspace,
    });
    await client.connect();
    try {
      for (
        const ddl of [
          `CREATE TABLE "Event" (id text PRIMARY KEY, "createdAt" timestamp, "updatedAt" timestamp,
            "title" text, "due" timestamp, "place" frozen<tuple<double, double>>, "seats" bigint,
            "owner" frozen<map<text, text>>)`,
          `CREATE TABLE "Course" (id text PRIMARY KEY, "createdAt" timestamp, "updatedAt" timestamp,
            "name" text, "students" frozen<map<text, text>>)`,
          `CREATE TABLE "Student" (id text PRIMARY KEY, "createdAt" timestamp, "updatedAt" timestamp,
            "name" text)`,
          `CREATE TABLE "Item" (id text PRIMARY KEY, "createdAt" timestamp, "updatedAt" timestamp,
            "name" text, "n" bigint, "ok" boolean, "owner" frozen<map<text, text>>)`,
          `CREATE TABLE "_Session" (id text PRIMARY KEY, "updatedAt" timestamp, "tokenHash" text,
            "leaseUntil" bigint)`,
        ]
      ) await client.execute(ddl);

      const adapter = createScyllaAdapter(client);
      const db = createDb(() => adapter as never);

      await t.step("dates: timestamps read back as ISO, Parse Dates as Date", async () => {
        const created = await db.create("Event", {
          title: "launch",
          due: { __type: "Date", iso: ISO },
          owner: pointer("_User", "u1"),
          seats: 12,
        });
        const read = await db.read("Event", created.objectId);
        assert(read);
        assertEquals(typeof read.createdAt, "string");
        assertEquals(read.createdAt, created.createdAt);
        assertInstanceOf(read.due, Date);
        assertEquals(read.seats, 12);
        assertEquals(read.owner, pointer("_User", "u1"));
        assertEquals(forClient(read).due, { __type: "Date", iso: ISO });
        assert(!("place" in read), "a column the row never set is not a field");

        // Range on a Parse Date, as Parse sends it.
        const before = await db.find("Event", {
          due: { $lt: { __type: "Date", iso: "2027-01-01T00:00:00Z" } },
        });
        assertEquals(before.map((o) => o.objectId), [created.objectId]);
        const after = await db.find("Event", { due: { $gt: { __type: "Date", iso: ISO } } });
        assertEquals(after, []);

        // update() owns updatedAt: the given one is ignored, createdAt never changes.
        await new Promise((r) => setTimeout(r, 5));
        await adapter.update("Event", created.objectId, {
          title: "moved",
          createdAt: "2000-01-01T00:00:00.000Z",
          updatedAt: "2000-01-01T00:00:00.000Z",
        } as any);
        const moved = await db.read("Event", created.objectId);
        assertEquals(moved!.title, "moved");
        assertEquals(moved!.createdAt, created.createdAt);
        assert(moved!.updatedAt > created.updatedAt);
      });

      await t.step("GeoPoints: stored, read back and queried", async () => {
        const shops: Record<string, string> = {};
        for (
          const [name, p] of [
            ["sol", geo(40.4168, -3.7038)],
            ["retiro", geo(40.4153, -3.6845)], // ~1.7 km from sol
            ["barcelona", geo(41.3874, 2.1686)], // ~505 km
            ["sydney", geo(-33.8688, 151.2093)],
          ] as const
        ) {
          shops[name] = (await db.create("Event", { title: name, place: p })).objectId;
        }
        const sol = await db.read("Event", shops.sol);
        assertEquals(sol!.place, geo(40.4168, -3.7038));

        const near = await adapter.find("Event", {
          where: { place: { $nearSphere: geo(40.4168, -3.7038), $maxDistanceInKilometers: 10 } },
        });
        assertEquals(near.map((o) => o.title), ["sol", "retiro"]);

        const sorted = await adapter.find("Event", {
          where: { place: { $nearSphere: geo(41.0, 0.0) } },
          limit: 3,
        });
        assertEquals(sorted.map((o) => o.title), ["barcelona", "retiro", "sol"]);

        const box = await adapter.find("Event", {
          where: { place: { $within: { $box: [geo(40, -4), geo(42, 3)] } } },
        });
        assertEquals(box.map((o) => o.title).sort(), ["barcelona", "retiro", "sol"]);

        const polygon = await adapter.find("Event", {
          where: {
            place: { $geoWithin: { $polygon: [geo(-40, 140), geo(-30, 140), geo(-30, 160)] } },
          },
        });
        assertEquals(polygon.map((o) => o.title), ["sydney"]);

        const sphere = await adapter.find("Event", {
          where: { place: { $geoWithin: { $centerSphere: [[2.17, 41.39], 0.01] } } },
        });
        assertEquals(sphere.map((o) => o.title), ["barcelona"]);

        const bad = await adapter.find("Event", {
          where: { place: { $within: { $box: [geo(0, 10), geo(1, 0)] } } },
        }).catch((e) => e);
        assertEquals(bad.code, 102);
      });

      await t.step(
        "relations: join tables, $relatedTo as the CRUD resolves it, Add/RemoveRelation",
        async () => {
          const course = await db.create("Course", { name: "CQL" });
          const [ada, bob, eve] = await Promise.all(
            ["ada", "bob", "eve"].map((name) => db.create("Student", { name })),
          );

          // As the CRUD writes a Relation: the marker on the object, then each member (crud.trait applyRelations).
          const { data, relations } = relationOps({
            students: {
              __op: "AddRelation",
              objects: [pointer("Student", ada.objectId), pointer("Student", bob.objectId)],
            },
          });
          await db.update("Course", course.objectId, data);
          for (const r of relations) {
            const join = joinClass(r.key, "Course");
            for (const relatedId of r.add) {
              if (await db.findOne(join, { owningId: course.objectId, relatedId })) continue;
              await db.insert(join, { owningId: course.objectId, relatedId });
            }
          }
          const marked = await db.read("Course", course.objectId);
          assertEquals(marked!.students, { __type: "Relation", className: "Student" });

          // $relatedTo, as the CRUD resolves it (crud.trait relatedIds), then the class query by objectId.
          const members = async () => {
            const rows = await db.find(joinClass("students", "Course"), {
              owningId: course.objectId,
            }, {
              limit: 10_001,
            });
            const ids = rows.map((r) => String(r.relatedId));
            const students = await db.find("Student", { objectId: { $in: ids } });
            return students.map((s) => s.name).sort();
          };
          assertEquals(await members(), ["ada", "bob"]);

          // A trait writing through db: AddRelation/RemoveRelation in one Batch.
          await adapter.update("Course", course.objectId, {
            students: {
              __op: "Batch",
              ops: [
                { __op: "AddRelation", objects: [pointer("Student", eve.objectId)] },
                { __op: "RemoveRelation", objects: [pointer("Student", ada.objectId)] },
              ],
            },
          });
          assertEquals(await members(), ["bob", "eve"]);

          // Adding a member twice keeps one row; the CRUD's RemoveRelation deletes by filter.
          await db.insert(joinClass("students", "Course"), {
            owningId: course.objectId,
            relatedId: bob.objectId,
          });
          assertEquals(await members(), ["bob", "eve"]);
          await db.delete(joinClass("students", "Course"), {
            owningId: course.objectId,
            relatedId: { $in: [bob.objectId] },
          });
          assertEquals(await members(), ["eve"]);
        },
      );

      await t.step("updateIf: lightweight transactions with Increment", async () => {
        await adapter.insert(
          "_Session",
          { objectId: "s1", tokenHash: "h", leaseUntil: 5 } as never,
        );
        const won = await adapter.updateIf!("_Session", "s1", {
          tokenHash: "h",
          leaseUntil: { $lt: 10 },
        }, {
          leaseUntil: { __op: "Increment", amount: 10 },
        });
        assertEquals(won, { objectId: "s1", leaseUntil: 15 });
        const lost = await adapter.updateIf!("_Session", "s1", { leaseUntil: { $lt: 10 } }, {
          leaseUntil: 0,
        });
        assertEquals(lost, null);
        const row = await adapter.findOne("_Session", { where: { objectId: "s1" } });
        assertEquals(row!.leaseUntil, 15);
        assertEquals(typeof row!.updatedAt, "string");
      });

      await t.step("what CQL would do wrong in silence is refused or done right", async () => {
        const code = async (p: Promise<unknown>) =>
          (await assertRejects(() => p) as { code?: number }).code;
        const item = async (id: string) =>
          await adapter.findOne("Item", { where: { objectId: id } });
        await adapter.insert("Item", { objectId: "a", name: "ana", n: 1, ok: true } as never);
        await adapter.insert("Item", { objectId: "b", n: 2 } as never);

        // Null in a WHERE matches nothing; a decimal in a bigint loses its decimals; "no" in a boolean is true.
        assertEquals(await code(adapter.find("Item", { where: { name: null } })), 102);
        assertEquals(
          await code(adapter.find("Item", { where: { name: { $exists: false } } })),
          102,
        );
        assertEquals(await code(adapter.find("Item", { where: { nope: 1 } })), 102);
        assertEquals(await code(adapter.find("Item", { where: { n: 1.5 } })), 111);
        assertEquals(await code(adapter.insert("Item", { n: 1.5 } as never)), 111);
        assertEquals(await code(adapter.insert("Item", { ok: "no" } as never)), 111);
        assertEquals(await code(adapter.insert("Item", { name: 5 } as never)), 111);

        // An INSERT with a repeated id does not write over the row, nor an UPDATE of no row creates one.
        assertEquals(
          await code(adapter.insert("Item", { objectId: "a", name: "x" } as never)),
          11000,
        );
        assertEquals((await item("a"))!.name, "ana");
        await adapter.update("Item", "ghost", { name: "x" });
        assertEquals(await adapter.updateIf!("Item", "ghost", { name: null }, { n: 1 }), null);
        assertEquals(await item("ghost"), null);

        // The operations of an update: done, or refused; never stored as a value.
        await adapter.update("Item", "a", {
          n: { __op: "Increment", amount: 4 },
          name: { __op: "Delete" },
          owner: { __op: "Delete" },
        });
        const { updatedAt: _, ...a } = (await item("a"))!;
        assertEquals(a, { objectId: "a", n: 5, ok: true } as never);
        assertEquals(
          await code(adapter.update("Item", "a", { name: { __op: "AddUnique", objects: ["x"] } })),
          102,
        );
      });

      await t.step("more than one page of rows (5000), and order over all of them", async () => {
        for (let i = 0; i < 5200; i += 200) {
          await Promise.all(
            Array.from(
              { length: 200 },
              (_, k) =>
                client.execute(`INSERT INTO "Item" (id, n) VALUES (?, ?)`, [
                  `m${i + k}`,
                  1000 + i + k,
                ], {
                  prepare: true,
                }),
            ),
          );
        }
        const where = { n: { $gte: 1000 } };
        assertEquals((await adapter.find("Item", { where })).length, 5200);
        const page = await adapter.find("Item", { where, order: "-n", skip: 1, limit: 2 });
        assertEquals(page.map((o) => o.n), [6198, 6197]);
      });
    } finally {
      await client.shutdown();
      await admin.execute(`DROP KEYSPACE IF EXISTS ${keyspace}`).catch(() => {});
      await admin.shutdown();
    }
  },
});
