/**
 * The sync of a mailbox when it is cut, repeated or run twice: the position is saved after what it covers is filed, one
 * lease per channel, and the app's adapter wins over the engine's.
 */
// deno-lint-ignore-file no-explicit-any
import { assertEquals, assertRejects } from "@std/assert";
import { EmailSyncTrait } from "../../src/traits/email/email.sync.trait.ts";
import { leaseChannel, LeaseLostError } from "../../src/traits/rest/channel-sync.ts";
import { memDb } from "./_route_harness.ts";

const message = (n: number, extra: Record<string, unknown> = {}) => ({
  from: "marta@example.test",
  to: ["ana@example.test"],
  subject: `S${n}`,
  messageId: `<${n}@x>`,
  sourceId: `src${n}`,
  references: [],
  sentAt: new Date(1_800_000_000_000 + n).toISOString(),
  ...extra,
});

/** A mailbox of ten messages, in pages of three, that says from where it was asked. */
function setup(provider = "custom", messages = Array.from({ length: 10 }, (_, i) => message(i))) {
  const db = memDb();
  const asked: unknown[] = [];
  const events: any[] = [];
  const t = (EmailSyncTrait as any).create({
    traits: { db, events: { emit: (name: string, data: any) => events.push([name, data]) } },
  });
  t.emailSync.registerAdapter({
    provider,
    fetchMessages: () => Promise.resolve([]),
    sendMessage: () => Promise.resolve({ messageId: "<sent@x>", rejected: ["no@x.test"] }),
    async *syncMessages(_c: any, p: any) {
      asked.push(p.state);
      for (let i = p.state?.n ?? 0; i < messages.length; i += 3) {
        yield {
          messages: messages.slice(i, i + 3),
          state: { n: Math.min(i + 3, messages.length) },
        };
      }
    },
  });
  return { db, api: t.emailSync, asked, events, messages };
}
const channel = async (api: any, provider = "custom") =>
  (await api.createChannel({ email: "ana@example.test", provider }, { master: true })).objectId;

Deno.test("sync: a cut in the middle of a page loses nothing and repeats nothing", async () => {
  const { db, api, asked, events } = setup();
  const id = await channel(api);
  const real = db.create;
  let n = 0;
  (db as any).create = (c: string, data: any) => {
    if (c === "EmailMessage" && ++n === 5) throw new Error("the database is gone");
    return real(c, data);
  };
  await assertRejects(() => api.syncChannel(id), Error, "the database is gone");
  assertEquals(db.rows.EmailMessage.length, 4);
  assertEquals(db.rows.EmailChannel[0].syncState, { n: 3 });
  assertEquals(db.rows.EmailChannel[0].lastSyncAt, undefined);
  (db as any).create = real;

  assertEquals(await api.syncChannel(id), { synced: 6, threads: 6 });
  assertEquals(asked, [null, { n: 3 }]);
  assertEquals(db.rows.EmailMessage.map((m: any) => m.subject).sort().length, 10);
  assertEquals(new Set(db.rows.EmailMessage.map((m: any) => m.subject)).size, 10);
  // The thread opened just before the cut is used, not opened again.
  assertEquals(db.rows.MessageThread.map((x: any) => x.messageCount), Array(10).fill(1));
  assertEquals(events.filter(([e]) => e === "Email.received").length, 10);
  assertEquals(await api.syncChannel(id), { synced: 0, threads: 0 });
});

Deno.test("sync: one at a time for a channel; a lease that ended is taken; who lost it cannot write", async () => {
  const { db, api } = setup();
  const id = await channel(api);
  const lease = (await leaseChannel(db, "EmailChannel", id))!;
  assertEquals(await leaseChannel(db, "EmailChannel", id), null);
  assertEquals(await api.syncChannel(id), { synced: 0, threads: 0, busy: true });
  await lease.save({ syncState: { n: 9 } });
  assertEquals((await api.syncChannel(id)).busy, true);

  // The replica that had it stopped: its lease ends, and another one goes on from what it saved.
  db.rows.EmailChannel[0].syncLease = `1:${db.rows.EmailChannel[0].syncLease.split(":")[1]}`;
  assertEquals(await api.syncChannel(id), { synced: 1, threads: 1 });
  await assertRejects(() => lease.save({ syncState: { n: 0 } }), LeaseLostError);
  await lease.release({ syncState: { n: 0 } });
  assertEquals(db.rows.EmailChannel[0].syncState, { n: 10 });
});

Deno.test("sync: another account starts again, and stops the sync of the old one", async () => {
  const { db, api } = setup();
  const id = await channel(api);
  await api.syncChannel(id);
  const running = (await leaseChannel(db, "EmailChannel", id))!;
  await api.updateChannel(id, { name: "x" }, { master: true });
  await running.save({});
  await api.updateChannel(id, { credentials: { password: "other-password" } }, { master: true });
  assertEquals(db.rows.EmailChannel[0].syncState, null);
  await assertRejects(() => running.save({ syncState: { n: 3 } }), LeaseLostError);
  assertEquals(await api.syncChannel(id), { synced: 0, threads: 0 });
});

Deno.test("sync: conversations by what a message answers, not by its subject", async () => {
  const other = { from: "eva@example.test" };
  const { db, api } = setup("custom", [
    message(1, { subject: "Hola" }),
    message(2, { subject: "Hola", ...other }),
    message(3, { subject: "Distinto", references: ["<1@x>"], ...other }),
    // No references: by subject, with the same person.
    message(4, { subject: "RE: Hola" }),
    // The Message-ID of another one: filed all the same.
    message(5, { subject: "Hola", messageId: "<1@x>", ...other }),
  ]);
  const id = await channel(api);
  assertEquals(await api.syncChannel(id), { synced: 5, threads: 3 });
  const of = (n: number) =>
    db.rows.EmailMessage.find((m: any) => m.sourceId === `src${n}`)!.threadId;
  assertEquals([of(1) === of(2), of(1) === of(3), of(1) === of(4)], [false, true, true]);
  const thread = db.rows.MessageThread.find((t: any) => t.objectId === of(1))!;
  assertEquals([thread.messageCount, thread.participants], [3, [
    "marta@example.test",
    "ana@example.test",
    "eva@example.test",
  ]]);

  const sent = await api.sendEmail(id, ["marta@example.test"], "Re: Hola", "b", undefined, of(1));
  assertEquals([sent.references, sent.rejected], [["<4@x>"], ["no@x.test"]]);
  assertEquals(
    db.rows.MessageThread.find((t: any) => t.objectId === of(1))!.messageCount,
    4,
  );
});

// Last: adapters are of the process, not of an app.
Deno.test("sync: the engine reads `imap` by itself, and the adapter of the app wins", async () => {
  const db = memDb();
  const api = (EmailSyncTrait as any).create({ traits: { db } }).emailSync;
  const id = await channel(api, "imap");
  await assertRejects(() => api.syncChannel(id), Error, "The channel has no imapHost");
  await assertRejects(
    () => api.sendEmail(id, ["b@example.test"], "s", "b"),
    Error,
    "The channel has no smtpHost",
  );
  const { api: own } = setup("imap");
  assertEquals(await own.syncChannel(await channel(own, "imap")), { synced: 10, threads: 10 });
});
