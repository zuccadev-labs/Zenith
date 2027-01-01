/**
 * Account flows (traits/auth/account-flows.ts) against a fake engine-auth account API that keeps its contract: one
 * code per purpose and account, a minute between codes, expiry, wrong tries counted, `reset` ending every session.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { AccountFlows } from "../../src/traits/auth/account-flows.ts";
import {
  type AccountApi,
  AccountApiError,
  type AccountView,
} from "../../src/traits/auth/account-client.ts";
import { ParseError } from "../../src/traits/auth/engine-auth.ts";
import { createSesAdapter, type SesMessage } from "../../src/adapters/email/ses.adapter.ts";

interface Acct {
  id: string;
  email: string;
  username: string;
  password: string;
  emailVerified: boolean;
  sessions: Set<string>;
}

class FakeEngineAuth implements AccountApi {
  accounts: Acct[] = [];
  codes = new Map<string, { code: string; exp: number; tries: number; at: number }>();
  constructor(public now: () => number) {}
  #byEmail = (e: string) => this.accounts.find((a) => a.email === e);
  #byId = (id: string) => this.accounts.find((a) => a.id === id);
  #view = (a: Acct): AccountView => ({
    id: a.id,
    email: a.email,
    username: a.username,
    emailVerified: a.emailVerified,
  });
  codeIssue(p: { email: string; purpose: "reset" | "verify"; code: string; ttlS?: number }) {
    const a = this.#byEmail(p.email);
    if (!a) return Promise.resolve({ issued: false });
    const k = `${a.id}:${p.purpose}`;
    const prev = this.codes.get(k);
    if (prev && this.now() < prev.at + 60_000) {
      return Promise.reject(
        new AccountApiError("rate_limited", "A code was sent less than a minute ago."),
      );
    }
    const ttl = (p.ttlS ?? (p.purpose === "reset" ? 900 : 86_400)) * 1000;
    this.codes.set(k, { code: p.code, exp: this.now() + ttl, tries: 0, at: this.now() });
    return Promise.resolve({ issued: true, user: this.#view(a) });
  }
  codeRedeem(p: { email: string; purpose: "reset" | "verify"; code: string; password?: string }) {
    const bad = () =>
      Promise.reject(new AccountApiError("bad_code", "The code is wrong or expired."));
    const a = this.#byEmail(p.email);
    if (!a) return bad();
    const k = `${a.id}:${p.purpose}`;
    const c = this.codes.get(k);
    if (!c || c.exp <= this.now() || c.tries >= 5) {
      this.codes.delete(k);
      return bad();
    }
    if (c.code !== p.code) {
      c.tries++;
      return bad();
    }
    this.codes.delete(k);
    if (p.purpose === "reset") {
      a.password = p.password!;
      a.sessions.clear();
    }
    a.emailVerified = true;
    return Promise.resolve(this.#view(a));
  }
  setPassword(p: { userId: string; current: string; password: string; keepSid?: string }) {
    const a = this.#byId(p.userId)!;
    if (a.password !== p.current) {
      return Promise.reject(new AccountApiError("invalid_credentials", "Wrong password."));
    }
    a.password = p.password;
    for (const s of [...a.sessions]) if (s !== p.keepSid) a.sessions.delete(s);
    return Promise.resolve(this.#view(a));
  }
  checkPassword(p: { userId: string; password: string }) {
    const a = this.#byId(p.userId)!;
    return a.password === p.password
      ? Promise.resolve({ ok: true as const })
      : Promise.reject(new AccountApiError("invalid_credentials", "Wrong password."));
  }
  update(p: { userId: string; email?: string; username?: string }) {
    const a = this.#byId(p.userId)!;
    if (p.email && this.accounts.some((o) => o !== a && o.email === p.email)) {
      return Promise.reject(new AccountApiError("email_taken", "taken"));
    }
    // engine-auth 0.1.14 checks the name (RFC 8265), with a code per refusal.
    if (p.username && [...p.username].length < 3) {
      return Promise.reject(
        new AccountApiError("username_length", "A user name has 3 to 64 characters."),
      );
    }
    if (p.username && /\s|@/.test(p.username)) {
      return Promise.reject(new AccountApiError("username_character", "Bad character."));
    }
    if (p.username && this.accounts.some((o) => o !== a && o.username === p.username)) {
      return Promise.reject(new AccountApiError("username_taken", "taken"));
    }
    if (p.email) [a.email, a.emailVerified] = [p.email, false];
    if (p.username) a.username = p.username;
    return Promise.resolve(this.#view(a));
  }
}

function setup() {
  let t = 1_000_000;
  const now = () => t;
  const ea = new FakeEngineAuth(now);
  ea.accounts.push({
    id: "u1",
    email: "ana@example.test",
    username: "ana",
    password: "old-password-1",
    emailVerified: false,
    sessions: new Set(["sid-a", "sid-b"]),
  });
  const profiles = new Map<string, Record<string, unknown>>([
    ["u1", { objectId: "u1", email: "ana@example.test", username: "ana", emailVerified: false }],
  ]);
  const db = {
    find: () => Promise.resolve([]),
    findOne: (_c: string, q: { where?: Record<string, unknown> }) =>
      Promise.resolve(profiles.get(String(q.where?.objectId)) ?? null),
    insert: () => Promise.resolve({}),
    update: (_c: string, id: string, data: Record<string, unknown>) => {
      Object.assign(profiles.get(id)!, data);
      return Promise.resolve({});
    },
    delete: () => Promise.resolve(),
  };
  const sent: SesMessage[] = [];
  const ended: { userId: string; keep?: string }[] = [];
  const logs: string[] = [];
  const flows = new AccountFlows({
    api: ea,
    db,
    mail: createSesAdapter({
      region: "eu-west-1",
      from: "Zucca <no-reply@zucca.dev>",
      send: (m) => void sent.push(m) as never,
    }),
    links: {
      resetPassword: "https://www.zucca.dev/_/acceso/restablecer?token={token}&email={email}",
      verifyEmail: "https://www.zucca.dev/_/acceso/verificar?token={token}&email={email}",
    },
    appName: "Zucca",
    passwordMinLength: 8,
    endSessions: (userId, keep) => {
      ended.push({ userId, keep });
      return Promise.resolve();
    },
    now,
    log: (m) => void logs.push(m),
  });
  const tokenOf = (m: SesMessage) =>
    new URL(/https:\/\/\S+/.exec(m.text!)![0]).searchParams.get("token")!;
  return { flows, ea, profiles, sent, ended, logs, tokenOf, tick: (ms: number) => void (t += ms) };
}

const code = async (p: Promise<unknown>) => {
  const e = await p.then(() => null, (x) => x);
  assert(e instanceof ParseError, `expected a ParseError, got ${e}`);
  return e.code;
};

Deno.test("password reset: same answer for any address; one link; the code works once and ends every session", async () => {
  const s = setup();
  assertEquals(
    await s.flows.requestPasswordReset({ email: "nobody@example.test" }, "203.0.113.1"),
    {},
  );
  assertEquals(s.sent.length, 0, "no mail, and nothing in the answer says why");
  assertEquals(
    await s.flows.requestPasswordReset({ email: " ANA@example.test " }, "203.0.113.1"),
    {},
  );
  assertEquals(s.sent.length, 1);
  const mail = s.sent[0];
  assertEquals([mail.to, mail.from], ["ana@example.test", "Zucca <no-reply@zucca.dev>"]);
  assert(mail.html!.includes("Elegir una contraseña nueva") && mail.text!.includes("15 minutos"));
  const token = s.tokenOf(mail);
  assert(token.length >= 43, "32 random bytes");

  assertEquals(
    await code(
      s.flows.resetPassword({ email: "ana@example.test", token, password: "short" }, "ip"),
    ),
    142,
  );
  assertEquals(
    await code(
      s.flows.resetPassword({
        email: "ana@example.test",
        token: "x".repeat(43),
        password: "new-password-2",
      }, "ip"),
    ),
    142,
  );
  assertEquals(
    await s.flows.resetPassword(
      { email: "ana@example.test", token, password: "new-password-2" },
      "ip",
    ),
    {
      ok: true,
    },
  );
  assertEquals(s.ea.accounts[0].password, "new-password-2");
  assertEquals(s.ea.accounts[0].sessions.size, 0, "engine-auth ended its sessions");
  assertEquals(s.ended, [{ userId: "u1", keep: undefined }], "and Zenith ended its handles");
  assertEquals(s.profiles.get("u1")!.emailVerified, true, "the mailbox is proven");
  assertEquals(
    await code(
      s.flows.resetPassword({ email: "ana@example.test", token, password: "new-password-3" }, "ip"),
    ),
    142,
    "spent",
  );
});

Deno.test("password reset: engine-auth's one code a minute answers like a sent mail; requests are limited", async () => {
  const s = setup();
  await s.flows.requestPasswordReset({ email: "ana@example.test" }, "ip1");
  assertEquals(await s.flows.requestPasswordReset({ email: "ana@example.test" }, "ip1"), {});
  assertEquals(s.sent.length, 1, "the second, within the minute, sends nothing and says nothing");
  s.tick(61_000);
  await s.flows.requestPasswordReset({ email: "ana@example.test" }, "ip1");
  assertEquals(s.sent.length, 2);
  // 3 mails an hour per address.
  s.tick(61_000);
  assertEquals(await code(s.flows.requestPasswordReset({ email: "ana@example.test" }, "ip2")), 155);
  // 10 an hour per IP, whatever the address.
  for (let i = 0; i < 7; i++) {
    await s.flows.requestPasswordReset({ email: `x${i}@example.test` }, "ip3");
  }
  for (let i = 0; i < 3; i++) {
    await s.flows.requestPasswordReset({ email: `y${i}@example.test` }, "ip3");
  }
  assertEquals(await code(s.flows.requestPasswordReset({ email: "z@example.test" }, "ip3")), 155);
  assertEquals(await code(s.flows.requestPasswordReset({ email: "not-an-email" }, "ip4")), 125);
  assertEquals(await code(s.flows.requestPasswordReset({}, "ip4")), 204);
});

Deno.test("e-mail verification: link, redeem, _User.emailVerified; a verified address gets no mail", async () => {
  const s = setup();
  await s.flows.requestVerification({ email: "ana@example.test" }, "ip");
  assertEquals(s.sent.length, 1);
  assert(s.sent[0].subject.includes("confirma tu correo"));
  await s.flows.verifyEmail({ email: "ana@example.test", token: s.tokenOf(s.sent[0]) }, "ip");
  assertEquals(s.profiles.get("u1")!.emailVerified, true);
  s.tick(61_000);
  await s.flows.requestVerification({ email: "ana@example.test" }, "ip");
  assertEquals(s.sent.length, 1, "already verified");
});

Deno.test("change password: needs the current one; keeps the caller's session; a notice goes to the address", async () => {
  const s = setup();
  assertEquals(
    await code(
      s.flows.changePassword("u1", { currentPassword: "wrong", password: "new-password-2" }, {
        token: "r:t",
        sid: "sid-a",
      }),
    ),
    101,
  );
  assertEquals(
    await code(s.flows.changePassword("u1", { password: "new-password-2" }, { token: "r:t" })),
    142,
  );
  assertEquals(
    await code(
      s.flows.changePassword("u1", {
        currentPassword: "old-password-1",
        password: "old-password-1",
      }, { token: "r:t" }),
    ),
    142,
  );
  await s.flows.changePassword(
    "u1",
    { currentPassword: "old-password-1", password: "new-password-2" },
    { token: "r:mine", sid: "sid-a" },
  );
  assertEquals(s.ea.accounts[0].password, "new-password-2");
  assertEquals([...s.ea.accounts[0].sessions], ["sid-a"], "engine-auth kept the caller's session");
  assertEquals(s.ended, [{ userId: "u1", keep: "r:mine" }]);
  assertEquals(s.sent.at(-1)!.subject, "Zucca: Tu contraseña ha cambiado");
});

Deno.test("change e-mail: current password, new address unverified with a link, old address told; taken refused", async () => {
  const s = setup();
  s.ea.accounts.push({
    id: "u2",
    email: "bea@example.test",
    username: "bea",
    password: "pw-bea-123",
    emailVerified: true,
    sessions: new Set(),
  });
  assertEquals(
    await code(
      s.flows.changeEmail("u1", { email: "new@example.test", currentPassword: "nope" }, "ip"),
    ),
    101,
  );
  assertEquals(
    await code(
      s.flows.changeEmail(
        "u1",
        { email: "bea@example.test", currentPassword: "old-password-1" },
        "ip",
      ),
    ),
    203,
  );
  const r = await s.flows.changeEmail("u1", {
    email: "New@Example.test",
    currentPassword: "old-password-1",
  }, "ip");
  assertEquals(r, { email: "new@example.test", emailVerified: false });
  assertEquals([s.profiles.get("u1")!.email, s.profiles.get("u1")!.emailVerified], [
    "new@example.test",
    false,
  ]);
  const to = s.sent.map((m) => [m.to, m.subject]);
  assertEquals(to, [
    ["new@example.test", "Zucca: confirma tu correo"],
    ["ana@example.test", "Zucca: El correo de tu cuenta ha cambiado"],
  ]);
  assertEquals(s.ea.accounts[0].sessions.size, 2, "checking the password ends no session");
});

Deno.test("change username: format and uniqueness", async () => {
  const s = setup();
  s.ea.accounts.push({
    id: "u2",
    email: "bea@example.test",
    username: "bea",
    password: "x",
    emailVerified: true,
    sessions: new Set(),
  });
  // engine-auth's refusals: 142 with the reason, its message for the user.
  for (const [name, reason] of [["a", "username_length"], ["ana r", "username_character"]]) {
    const e = await s.flows.changeUsername("u1", { username: name }).then(() => null, (x) => x);
    assert(e instanceof ParseError);
    assertEquals([e.code, e.status, e.extra?.reason], [142, 400, reason], name);
  }
  assertEquals(await code(s.flows.changeUsername("u1", { username: "  " })), 200);
  assertEquals(await code(s.flows.changeUsername("u1", { username: "bea" })), 202);
  assertEquals(await s.flows.changeUsername("u1", { username: "ana.r" }), { username: "ana.r" });
  assertEquals(s.profiles.get("u1")!.username, "ana.r");
  // A name beyond ASCII is engine-auth's to judge (0.1.14 accepts it); the profile keeps what it stored.
  assertEquals(await s.flows.changeUsername("u1", { username: "pérez" }), { username: "pérez" });
});

Deno.test("engine-auth down: 503 with a clear message; a failed mail tells the caller nothing and never logs the link", async () => {
  const s = setup();
  s.ea.codeIssue = () => Promise.reject(new AccountApiError("unavailable", "no socket"));
  const e = await s.flows.requestPasswordReset({ email: "ana@example.test" }, "ip").catch((x) => x);
  assertEquals([e.code, e.status], [100, 503]);
  const t = setup();
  const failing = new AccountFlows({
    api: t.ea,
    db: {
      find: () => Promise.resolve([]),
      findOne: () => Promise.resolve(null),
      insert: () => Promise.resolve({}),
      update: () => Promise.resolve({}),
      delete: () => Promise.resolve(),
    },
    mail: {
      sendMail: () => Promise.reject(new Error("SES throttled")),
      sendPasswordResetEmail: () => Promise.reject(new Error("SES throttled")),
      sendVerificationEmail: () => Promise.reject(new Error("SES throttled")),
    },
    links: { resetPassword: "https://x/?t={token}", verifyEmail: "https://x/?t={token}" },
    appName: "Zucca",
    endSessions: () => Promise.resolve(),
    log: (m) => void t.logs.push(m),
  });
  // Only an address with an account gets to the mail: an error would tell it apart from one without.
  assertEquals(await failing.requestPasswordReset({ email: "ana@example.test" }, "ip"), {});
  assertEquals(await failing.requestVerification({ email: "ana@example.test" }, "ip"), {});
  assert(t.logs.some((l) => l.includes("SES throttled")), "the failure is logged");
  assert(t.logs.every((l) => !l.includes("https://x/")), "the link (the code) is never logged");
  await assertRejects(() =>
    failing.verifyEmail({ email: "ana@example.test", token: "short" }, "ip")
  );
});

Deno.test("routes: 501 without the account flows; beforePasswordResetRequest can refuse a request", async () => {
  const { userRoutes } = await import("../../src/traits/auth/engine-auth.ts");
  const { Zen } = await import("../../src/core/cloud.ts");
  const route = (rs: ReturnType<typeof userRoutes>, path: string) =>
    rs.find((r) => r.path === path)!;
  const req = (body: unknown) =>
    new Request("http://z/requestPasswordReset", { method: "POST", body: JSON.stringify(body) });
  const off = userRoutes(() => null as never, () => null);
  for (
    const p of [
      "/requestPasswordReset",
      "/account/resetPassword",
      "/verificationEmailRequest",
      "/account/email",
    ]
  ) {
    assertEquals((await route(off, p).handler(req({}), {})).status, 501, p);
  }
  const s = setup();
  const on = userRoutes(() => null as never, () => s.flows);
  Zen.Cloud.beforePasswordResetRequest((r: { object: { email?: string } }) => {
    if (String(r.object.email).endsWith("@blocked.test")) throw new Error("not for this domain");
  });
  try {
    // Without a client address the limits cannot tell clients apart: refused, never one shared bucket.
    const unknown = await route(on, "/requestPasswordReset").handler(
      req({ email: "ana@example.test" }),
      {},
    );
    assertEquals(unknown.status, 503);
    const relayed = await route(on, "/requestPasswordReset").handler(
      req({ email: "ana@example.test" }),
      { clientIp: "10.0.0.2", clientIpSource: "relayed" },
    );
    assertEquals(relayed.status, 503);
    assertEquals(s.sent.length, 0);
    const refused = await route(on, "/requestPasswordReset").handler(
      req({ email: "x@blocked.test" }),
      { clientIp: "203.0.113.8" },
    );
    assertEquals(refused.status, 400);
    assertEquals((await refused.json()).code, 142);
    const ok = await route(on, "/requestPasswordReset").handler(
      req({ email: "ana@example.test" }),
      {
        clientIp: "203.0.113.9",
      },
    );
    assertEquals([ok.status, await ok.json()], [200, {}]);
    assertEquals(s.sent.length, 1);
  } finally {
    Zen.Cloud.beforePasswordResetRequest(() => {}); // leave a harmless one for later tests in this process
  }
});
