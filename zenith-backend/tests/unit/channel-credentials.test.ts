/**
 * The credentials of email and calendar channels at rest: encrypted with ZENITH_CHANNEL_SECRETS_KEY and bound to
 * their channel, in clear only for the adapter, and refused in production without the key. What was stored in clear
 * keeps working and is encrypted when the channel is used.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertRejects } from "@std/assert";
import { isSealed } from "../../src/core/crypto.ts";
import { CalendarSyncTrait } from "../../src/traits/calendar/calendar.sync.trait.ts";
import { EmailSyncTrait } from "../../src/traits/email/email.sync.trait.ts";
import {
  CHANNEL_SECRETS_KEY_ENV,
  channelCredentials,
} from "../../src/traits/rest/channel-credentials.ts";
import { memDb } from "./_route_harness.ts";

const KEY = "k".repeat(40);
const SECRET = { user: "ana", password: "hunter2-hunter2" };

async function withKey(key: string | undefined, fn: () => Promise<void>) {
  const before = Deno.env.get(CHANNEL_SECRETS_KEY_ENV);
  if (key) Deno.env.set(CHANNEL_SECRETS_KEY_ENV, key);
  else Deno.env.delete(CHANNEL_SECRETS_KEY_ENV);
  try {
    await fn();
  } finally {
    if (before === undefined) Deno.env.delete(CHANNEL_SECRETS_KEY_ENV);
    else Deno.env.set(CHANNEL_SECRETS_KEY_ENV, before);
  }
}

Deno.test("email: stored encrypted, the adapter gets it in clear, an old one is encrypted on use", () =>
  withKey(KEY, async () => {
    const db = memDb();
    const { emailSync: api } = (EmailSyncTrait as any).create({ traits: { db } });
    const seen: unknown[] = [];
    api.registerAdapter({
      provider: "custom",
      fetchMessages: (c: any) => (seen.push(c.credentials), Promise.resolve([])),
      sendMessage: (c: any) => (seen.push(c.credentials), Promise.resolve({ messageId: "m" })),
    });
    const ch = await api.createChannel({
      email: "a@example.test",
      provider: "custom",
      credentials: SECRET,
    });
    assert(isSealed(db.rows.EmailChannel[0].credentials));
    await api.syncChannel(ch.objectId);
    await api.sendEmail(ch.objectId, ["b@example.test"], "s", "b");
    await api.updateChannel(ch.objectId, { credentials: { token: "another-token" } });
    assert(isSealed(db.rows.EmailChannel[0].credentials));
    await api.syncChannel(ch.objectId);
    assertEquals(seen, [SECRET, SECRET, { token: "another-token" }]);

    db.rows.EmailChannel[0].credentials = SECRET;
    await api.syncChannel(ch.objectId);
    assertEquals(seen.at(-1), SECRET);
    assert(isSealed(db.rows.EmailChannel[0].credentials));
    await api.syncChannel(ch.objectId);
    assertEquals(seen.at(-1), SECRET);
  }));

Deno.test("calendar: stored encrypted, the adapter gets it in clear in every operation", () =>
  withKey(KEY, async () => {
    const db = memDb();
    const { calendarSync: api } = (CalendarSyncTrait as any).create({ traits: { db } });
    const seen: unknown[] = [];
    const note = (c: any) => void seen.push(c.credentials);
    api.registerAdapter({
      provider: "custom",
      fetchEvents: (c: any) => (note(c), Promise.resolve([])),
      createEvent: (c: any) => (note(c), Promise.resolve({ externalId: "x" })),
      updateEvent: (c: any) => (note(c), Promise.resolve()),
      deleteEvent: (c: any) => (note(c), Promise.resolve()),
    });
    const ch = await api.createChannel({
      email: "a@example.test",
      provider: "custom",
      credentials: SECRET,
    });
    assert(isSealed(db.rows.CalendarChannel[0].credentials));
    await api.syncChannel(ch.objectId);
    const ev = await api.createEvent({
      channelId: ch.objectId,
      title: "t",
      startAt: "2027-01-01T10:00:00Z",
      endAt: "2027-01-01T11:00:00Z",
    });
    await api.updateEvent(ev.objectId, { title: "u" });
    await api.deleteEvent(ev.objectId);
    assertEquals(seen, [SECRET, SECRET, SECRET, SECRET]);
  }));

Deno.test("an adapter's error is stored and logged without the credentials", () =>
  withKey(KEY, async () => {
    const db = memDb();
    const { emailSync: api } = (EmailSyncTrait as any).create({ traits: { db } });
    const fail = (c: any) => Promise.reject(new Error(`LOGIN ${c.credentials.password} refused`));
    api.registerAdapter({ provider: "custom", fetchMessages: fail, sendMessage: fail });
    const ch = await api.createChannel({
      email: "a@example.test",
      provider: "custom",
      credentials: SECRET,
    });
    const logged: string[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => void logged.push(a.join(" "));
    try {
      await assertRejects(() => api.syncChannel(ch.objectId));
      await assertRejects(() => api.sendEmail(ch.objectId, ["b@example.test"], "s", "b"));
    } finally {
      console.warn = warn;
    }
    assertEquals(db.rows.EmailChannel[0].errorMsg, "LOGIN *** refused");
    assertEquals(logged, ["[emailSync] custom: LOGIN *** refused"]);
  }));

Deno.test("the key: needed in production, long enough, the right one, and one channel's do not open in another", async () => {
  const db = memDb();
  const make = (key?: string, production = true) =>
    channelCredentials(db, "EmailChannel", { env: () => key, production });
  const status = async (p: Promise<unknown>) => ((await assertRejects(() => p)) as any).httpStatus;

  assertEquals(await status(make().protect("a", SECRET)), 503);
  assertEquals(await status(make("short").protect("a", SECRET)), 503);
  assertEquals(await make(undefined, false).protect("a", SECRET), SECRET);

  const sealed = await make(KEY).protect("a", SECRET);
  assertEquals(
    (await make(KEY).open({ objectId: "a", credentials: sealed })).credentials,
    SECRET as unknown,
  );
  assertEquals(await status(make(KEY).open({ objectId: "b", credentials: sealed })), 503);
  assertEquals(
    await status(make("z".repeat(40)).open({ objectId: "a", credentials: sealed })),
    503,
  );
  assertEquals(await status(make().open({ objectId: "a", credentials: sealed })), 503);
  // Stored in clear before there was a key: production keeps using it.
  assertEquals((await make().open({ objectId: "a", credentials: SECRET })).credentials, SECRET);
});
