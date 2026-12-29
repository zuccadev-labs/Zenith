/**
 * Connecting a mailbox or a calendar with Google or Microsoft: who may finish it, what is stored, when the token is
 * renewed, and to which servers it goes. The providers are played by a `fetch` of the test.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { CalendarSyncTrait } from "../../src/traits/calendar/calendar.sync.trait.ts";
import { EmailSyncTrait } from "../../src/traits/email/email.sync.trait.ts";
import { channelOAuth } from "../../src/traits/rest/channel-oauth.ts";
import { keyOnly, master, memDb, routerFor, user } from "./_route_harness.ts";

const BACK = "https://app.example.test/connected";
const CONFIG = {
  redirectURIs: [BACK],
  google: { clientId: "gid", clientSecret: "google-app-secret" },
  microsoft: { clientId: "mid", clientSecret: "microsoft-app-secret" },
};
const MAIL_SCOPE: Record<string, string> = {
  google: "openid email https://mail.google.com/",
  microsoft:
    "openid https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send",
};
const idToken = (claims: unknown) => `h.${btoa(JSON.stringify(claims)).replace(/=+$/, "")}.s`;

interface Lab {
  db: any;
  call: any;
  api: any;
  /** What the adapter got each time. */
  used: any[];
  asked: Array<{ url: string; body: Record<string, string> }>;
  answer: (body: Record<string, string>) => { status?: number; body: any };
  connect(who: string, extra?: any, finish?: any): Promise<any>;
}

async function lab(fn: (l: Lab) => Promise<void>, use: "mail" | "calendar" = "mail") {
  const env = "ZENITH_CHANNEL_SECRETS_KEY";
  const [before, realFetch, realError] = [Deno.env.get(env), globalThis.fetch, console.error];
  Deno.env.set(env, "k".repeat(40));
  console.error = () => {};
  const db = memDb();
  const used: any[] = [];
  const mail = use === "mail";
  const deps = { traits: { db }, resolveHost: () => Promise.resolve(["93.184.216.34"]) };
  const t = ((mail ? EmailSyncTrait : CalendarSyncTrait) as any).create(deps);
  const api = mail ? t.emailSync : t.calendarSync;
  api.useOAuth(CONFIG);
  const read = (channel: any) => (used.push(channel), Promise.resolve([]));
  if (mail) {
    for (const provider of ["gmail", "outlook"]) {
      api.registerAdapter({ provider, fetchMessages: read, sendMessage: read });
    }
  } else api.registerAdapter({ provider: "google", fetchEvents: read });
  const call = routerFor(mail ? t.email_routes : t.calendar_routes);
  const base = mail ? "/zen/email" : "/zen/calendar";
  const l: Lab = {
    db,
    call,
    api,
    used,
    asked: [],
    answer: () => ({ body: {} }),
    async connect(who, extra = {}, finish = {}) {
      const started = await call(user(who), "POST", `${base}/channels/connect`, {
        provider: "google",
        redirectURI: BACK,
        ...extra,
      });
      if (started.status !== 200) return started;
      const state = new URL(started.body.url).searchParams.get("state");
      return await call(user(finish.as ?? who), "POST", `${base}/channels/connect/finish`, {
        state: finish.state ?? state,
        code: "the-code",
      });
    },
  };
  globalThis.fetch = (async (url: string, init: any) => {
    const body = Object.fromEntries(init.body as URLSearchParams);
    l.asked.push({ url: String(url), body });
    const { status = 200, body: out } = l.answer(body);
    return new Response(JSON.stringify(out), { status });
  }) as any;
  try {
    await fn(l);
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
    before === undefined ? Deno.env.delete(env) : Deno.env.set(env, before);
  }
}

const granted = (over: any = {}) => ({
  body: {
    access_token: "access-1",
    refresh_token: "refresh-1",
    expires_in: 3600,
    scope: MAIL_SCOPE.google,
    id_token: idToken({ email: "ana@gmail.test" }),
    ...over,
  },
});

Deno.test("connect: the consent has PKCE, and the channel keeps its tokens encrypted and unseen", async () => {
  await lab(async (l) => {
    l.answer = () => granted();
    const started = await l.call(user("u1"), "POST", "/zen/email/channels/connect", {
      provider: "google",
      redirectURI: BACK,
    });
    const url = new URL(started.body.url);
    assertEquals([url.origin, url.searchParams.get("access_type")], [
      "https://accounts.google.com",
      "offline",
    ]);
    assert(!started.body.url.includes("google-app-secret"));
    const done = await l.connect("u1");
    assertEquals(done.status, 200, JSON.stringify(done.body));
    assertEquals([done.body.email, done.body.provider, done.body.imapHost], [
      "ana@gmail.test",
      "gmail",
      "imap.gmail.com",
    ]);
    assertEquals(l.asked[0].url, "https://oauth2.googleapis.com/token");
    assertEquals([l.asked[0].body.code, l.asked[0].body.redirect_uri], ["the-code", BACK]);
    assertEquals(l.asked[0].body.code_verifier.length, 43);
    const seen = JSON.stringify([done.body, l.db.rows]);
    for (const secret of ["access-1", "refresh-1", "google-app-secret"]) {
      assert(!seen.includes(secret), secret);
    }
    // The same account again is the same channel.
    await l.connect("u1");
    assertEquals(l.db.rows.EmailChannel.length, 1);
  });
});

Deno.test("connect: only who started it finishes it, in time, and only on a page of the app", async () => {
  await lab(async (l) => {
    l.answer = () => granted();
    const reason = async (r: Promise<any>) => (await r).body.reason;
    assertEquals(await reason(l.connect("u1", {}, { as: "u2" })), "bad_state");
    assertEquals(await reason(l.connect("u1", {}, { state: "enc:v1:AAAA" })), "bad_state");
    assertEquals(
      await reason(l.connect("u1", { redirectURI: `${BACK}/x` })),
      "redirect_not_allowed",
    );
    const clock = Date.now;
    const { body } = await l.call(user("u1"), "POST", "/zen/email/channels/connect", {
      provider: "google",
      redirectURI: BACK,
    });
    Date.now = () => clock() + 11 * 60_000;
    try {
      const state = new URL(body.url).searchParams.get("state");
      assertEquals(await reason(l.connect("u1", {}, { state })), "bad_state");
    } finally {
      Date.now = clock;
    }
    assertEquals(l.asked, [], "nothing was asked with a state that is not good");
    for (const who of [master, keyOnly]) {
      const r = await l.call(who, "POST", "/zen/email/channels/connect", {
        provider: "google",
        redirectURI: BACK,
      });
      assert(r.status === 401 || r.status === 403, String(r.status));
    }
    assertEquals(l.db.rows.EmailChannel ?? [], []);
  });
});

Deno.test("connect: a permission left out, a used code or another account connects nothing", async () => {
  await lab(async (l) => {
    const reason = async (r: Promise<any>) => (await r).body.reason;
    l.answer = () => granted({ scope: "openid email" });
    assertEquals(await reason(l.connect("u1")), "scope_missing");
    l.answer = () => granted({ refresh_token: undefined });
    assertEquals(await reason(l.connect("u1")), "scope_missing");
    l.answer = () => ({ status: 400, body: { error: "invalid_grant" } });
    assertEquals(await reason(l.connect("u1")), "bad_code");
    l.answer = () => ({ status: 500, body: { error_description: "refresh-1" } });
    const failed = await l.connect("u1");
    assertEquals([failed.status, JSON.stringify(failed.body).includes("refresh-1")], [502, false]);
    assertEquals(l.db.rows.EmailChannel ?? [], []);

    l.answer = () => granted();
    const { body: channel } = await l.connect("u1");
    const again = { channelId: channel.objectId };
    assertEquals((await l.connect("u2", again)).status, 404);
    l.answer = () => granted({ id_token: idToken({ email: "other@gmail.test" }) });
    assertEquals(await reason(l.connect("u1", again)), "other_account");
  });
});

Deno.test("access: a token is renewed before it ends, and the new permission is kept", async () => {
  await lab(async (l) => {
    l.answer = () =>
      granted({
        scope: MAIL_SCOPE.microsoft,
        id_token: idToken({ preferred_username: "ana@contoso.test", email: "alias@contoso.test" }),
      });
    const { body: channel } = await l.connect("u1", { provider: "microsoft" });
    assertEquals([channel.email, channel.provider], ["ana@contoso.test", "outlook"]);
    await l.api.syncChannel(channel.objectId);
    assertEquals(l.used[0].credentials, { user: "ana@contoso.test", accessToken: "access-1" });
    assertEquals(l.asked.length, 1, "still good: not renewed");

    const clock = Date.now;
    l.answer = (b) => ({
      body: { access_token: `after-${b.refresh_token}`, refresh_token: "refresh-2", expires_in: 1 },
    });
    Date.now = () => clock() + 3590_000;
    try {
      await l.api.syncChannel(channel.objectId);
      await l.api.syncChannel(channel.objectId);
    } finally {
      Date.now = clock;
    }
    assertEquals(l.used.slice(1).map((c) => c.credentials.accessToken), [
      "after-refresh-1",
      "after-refresh-2",
    ]);
    assertEquals(l.asked[1].body.grant_type, "refresh_token");
  });
});

Deno.test("access: a permission taken back says to connect again, and connecting again repairs it", async () => {
  await lab(async (l) => {
    l.answer = () => granted({ expires_in: 1 });
    const { body: channel } = await l.connect("u1");
    l.answer = () => ({ status: 400, body: { error: "invalid_grant" } });
    const e = await assertRejects(() => l.api.syncChannel(channel.objectId)) as any;
    assertEquals(e.extra?.reason, "reconnect_required");
    const row = l.db.rows.EmailChannel[0];
    assertEquals([row.status, /connect it again/.test(row.errorMsg)], ["error", true]);
    l.answer = () => granted();
    const back = await l.connect("u1", { channelId: channel.objectId });
    assertEquals([back.body.objectId, back.body.status, back.body.errorMsg], [
      channel.objectId,
      "active",
      null,
    ]);
    await l.api.syncChannel(channel.objectId);
  });
});

Deno.test("access: the token goes only to the provider's servers, and nobody writes one by hand", async () => {
  await lab(async (l) => {
    l.answer = () => granted();
    const { body: channel } = await l.connect("u1");
    const at = `/zen/email/channels/${channel.objectId}`;
    const moved = await l.call(user("u1"), "PUT", at, { imapHost: "93.184.216.34" });
    assertEquals([moved.status, moved.body.imapHost], [200, "93.184.216.34"]);
    await l.call(master, "PUT", at, { smtpHost: "10.0.0.1", imapHost: "10.0.0.1" });
    await l.api.syncChannel(channel.objectId);
    assertEquals([l.used[0].imapHost, l.used[0].smtpHost, l.used[0].hostsTrusted], [
      "imap.gmail.com",
      "smtp.gmail.com",
      false,
    ]);
    const forged = { oauth: "google", refreshToken: "x", accessToken: "y", expiresAt: 9e15 };
    assertEquals((await l.call(user("u1"), "PUT", at, { credentials: forged })).status, 400);
    const created = { email: "a@b.test", provider: "gmail", credentials: forged };
    assertEquals((await l.call(user("u1"), "POST", "/zen/email/channels", created)).status, 400);
  });
});

Deno.test("connect: a Google calendar by its address; Microsoft's is not offered", async () => {
  await lab(async (l) => {
    l.answer = () => granted({ scope: "openid https://www.googleapis.com/auth/calendar" });
    const { body } = await l.connect("u1");
    assertEquals([body.provider, body.url], [
      "google",
      "https://apidata.googleusercontent.com/caldav/v2/ana%40gmail.test/events/",
    ]);
    await l.api.syncChannel(body.objectId);
    assertEquals(l.used[0].credentials, { user: "ana@gmail.test", accessToken: "access-1" });
    assertEquals((await l.connect("u1", { provider: "microsoft" })).body.reason, "not_offered");
    l.api.useOAuth(undefined);
    assertEquals((await l.connect("u1")).body.reason, "not_offered");
  }, "calendar");
});

Deno.test("channelOAuth: a configuration that would not work stops the boot", () => {
  const { configure } = channelOAuth("mail", () => "");
  const google = CONFIG.google;
  for (
    const [config, said] of [
      [{ redirectURIs: [], google }, "redirectURIs"],
      [{ redirectURIs: ["http://app.example.test/"], google }, "https"],
      [{ redirectURIs: [BACK] }, "google or microsoft"],
      [{ redirectURIs: [BACK], google: { clientId: "x", clientSecret: "" } }, "clientSecret"],
      [{ ...CONFIG, microsoft: { ...CONFIG.microsoft, tenant: "a/b" } }, "tenant"],
    ] as any[]
  ) assertThrows(() => configure(config), Error, said);
  configure({ redirectURIs: ["http://localhost:5173/back"], google });
});
