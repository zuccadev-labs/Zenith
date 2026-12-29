/**
 * The mail adapter the engine brings, against real servers: Dovecot (IMAP) and Mailpit (SMTP), both with TLS from a test
 * CA, and MongoDB. Each test runs with Zenith's own adapter and, with ENGINE_MAIL_LIB_DIR, with engine-mail. Needs
 * ZENITH_TEST_MONGO and what `tools/mail-lab.sh up <folder>` prints, with its CA in DENO_CERT.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { ImapFlow } from "imapflow";
import { MongoClient } from "mongodb";
import { createZenithApp } from "../../src/mod.ts";

const env = (k: string) => Deno.env.get(k) ?? "";
const MONGO = env("ZENITH_TEST_MONGO");
const PASSWORD = env("ZENITH_TEST_MAIL_PASSWORD");
const IMAP = Number(env("ZENITH_TEST_IMAP_PORT"));
const IMAP_STARTTLS = Number(env("ZENITH_TEST_IMAP_STARTTLS_PORT"));
const SMTP = Number(env("ZENITH_TEST_SMTP_PORT"));
const MAILPIT = env("ZENITH_TEST_MAILPIT");
const ENGINE = env("ENGINE_MAIL_LIB_DIR");
const MASTER = { master: true };

/** A mailbox of its own: the server takes any user with the password. */
const newUser = () => `u${crypto.randomUUID().slice(0, 8)}@example.test`;

async function inbox<T>(user: string, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = new ImapFlow({
    host: "localhost",
    port: IMAP,
    secure: true,
    auth: { user, pass: PASSWORD },
    logger: false,
  });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.logout();
  }
}

const mail = (headers: Record<string, string>, body: string) =>
  Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join("\r\n") + "\r\n\r\n" + body;

const deliver = (user: string, ...messages: string[]) =>
  inbox(user, async (c) => {
    for (const m of messages) await c.append("INBOX", m);
  });

const simple = (n: string | number, extra: Record<string, string> = {}) =>
  mail({
    From: "Marta Ruiz <marta@example.test>",
    To: "ventas@example.test",
    Subject: `Pedido ${n}`,
    "Message-ID": `<${n}.${crypto.randomUUID()}@example.test>`,
    "Content-Type": "text/plain; charset=utf-8",
    ...extra,
  }, `Hola ${n}`);

interface Lab {
  /** As many engines as replicas, on one database. */
  mail: any[];
  db: ReturnType<MongoClient["db"]>;
  logged: string[];
  channel(user: string, extra?: Record<string, unknown>): Promise<string>;
}

function test(name: string, replicas: number, fn: (lab: Lab) => Promise<void>) {
  for (const engine of [false, true]) testWith(engine, name, replicas, fn, () => engine);
}

function testWith(
  viaEngine: boolean,
  name: string,
  replicas: number,
  fn: (lab: Lab) => Promise<void>,
  /** Which replicas use engine-mail. */
  onEngine: (replica: number) => boolean,
) {
  Deno.test({
    name: `mail, real servers${viaEngine ? ", engine-mail" : ""}: ${name}`,
    ignore: !MONGO || !PASSWORD || !IMAP || (viaEngine && !ENGINE),
    sanitizeResources: false,
    sanitizeOps: false,
    fn: async () => {
      const appId = `mail${crypto.randomUUID().slice(0, 8)}`;
      const before = Deno.env.get("ZENITH_CHANNEL_SECRETS_KEY");
      Deno.env.set("ZENITH_CHANNEL_SECRETS_KEY", "k".repeat(40));
      const client = await new MongoClient(`${MONGO}/?directConnection=true`).connect();
      const logged: string[] = [];
      const real = { log: console.log, warn: console.warn, error: console.error };
      for (const k of Object.keys(real) as (keyof typeof real)[]) {
        console[k] = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
      }
      const engines: any[] = [];
      try {
        for (let i = 0; i < replicas; i++) {
          const { engine } = await createZenithApp({
            appId,
            masterKey: "m".repeat(64),
            serverURL: "http://localhost:1/parse",
            port: 1,
            databaseURI: `${MONGO}/?directConnection=true`,
            ...(onEngine(i)
              ? {
                channelEngines: {
                  mail: { libDir: ENGINE, ca: Deno.readTextFileSync(env("DENO_CERT")) },
                },
              }
              : {}),
          } as any);
          engines.push(engine);
        }
        const mail = engines.map((e) => e.emailSync);
        await fn({
          mail,
          logged,
          db: client.db(appId),
          channel: async (user, extra = {}) =>
            (await mail[0].createChannel({
              name: "Ventas",
              email: user,
              provider: "imap",
              imapHost: "localhost",
              imapPort: IMAP,
              smtpHost: "localhost",
              smtpPort: SMTP,
              smtpTls: "starttls",
              credentials: {
                user,
                password: PASSWORD,
                smtp: { user: "ana@example.test", password: PASSWORD },
              },
              ...extra,
            }, MASTER)).objectId,
        });
        const text = logged.join("\n");
        assert(!text.includes(PASSWORD), "the password is in the log");
      } finally {
        Object.assign(console, real);
        for (const e of engines) await e.dispose?.();
        await client.db(appId).dropDatabase();
        await client.close();
        if (before === undefined) Deno.env.delete("ZENITH_CHANNEL_SECRETS_KEY");
        else Deno.env.set("ZENITH_CHANNEL_SECRETS_KEY", before);
      }
    },
  });
}

const messages = (db: Lab["db"], channelId: string) =>
  db.collection("EmailMessage").find({ channelId }).sort({ subject: 1 }).toArray() as Promise<
    any[]
  >;
const threads = (db: Lab["db"], channelId: string) =>
  db.collection("MessageThread").find({ channelId }).toArray() as Promise<any[]>;

test(
  "it files what arrived, once, with its contact and its conversation",
  1,
  async ({ mail: [api], db, channel }) => {
    const user = newUser();
    await db.collection<any>("Contact").insertOne({ _id: "c1", email: "marta@example.test" });
    const first = "<first@example.test>";
    await deliver(
      user,
      mail(
        {
          From: "Marta Ruiz <Marta@Example.test>",
          To: user,
          Subject: "=?utf-8?Q?Presupuesto_de_ma=C3=B1ana?=",
          "Message-ID": first,
          "MIME-Version": "1.0",
          "Content-Type": 'multipart/mixed; boundary="x"',
        },
        [
          "--x",
          'Content-Type: multipart/alternative; boundary="y"',
          "",
          "--y",
          "Content-Type: text/plain; charset=iso-8859-1",
          "Content-Transfer-Encoding: quoted-printable",
          "",
          "El se=F1or",
          "--y",
          "Content-Type: text/html; charset=utf-8",
          "Content-Transfer-Encoding: base64",
          "",
          btoa("<p>hola</p>"),
          "--y--",
          "--x",
          "Content-Type: application/pdf",
          'Content-Disposition: attachment; filename="../../etc/plano.pdf"',
          "Content-Transfer-Encoding: base64",
          "",
          btoa("x".repeat(3000)),
          "--x--",
          "",
        ].join("\r\n"),
      ),
      mail({ From: "luis@example.test", To: user, "Message-ID": "<n@example.test>" }, "sin asunto"),
    );
    const id = await channel(user);
    assertEquals(await api.syncChannel(id), { synced: 2, threads: 2 });
    assertEquals(await api.syncChannel(id), { synced: 0, threads: 0 });

    const [none, quote] = await messages(db, id);
    assertEquals([none.subject, none.bodyText.trim()], ["(sin asunto)", "sin asunto"]);
    assertEquals(quote.subject, "Presupuesto de mañana");
    assertEquals(quote.bodyText.trim(), "El señor");
    assertEquals(quote.bodyHtml.trim(), "<p>hola</p>");
    assertEquals(quote.attachments.map((a: any) => [a.name, a.mimeType, a.url]), [
      [".._.._etc_plano.pdf", "application/pdf", ""],
    ]);
    const thread = (await threads(db, id)).find((t) => t.subject === quote.subject);
    assertEquals([thread.targetClassName, thread.targetId], ["Contact", "c1"]);

    await deliver(
      user,
      // Answers the first one, whatever its subject says.
      simple("a", { Subject: "Otra cosa", References: `<x@y> ${first}` }),
      // The same subject from somebody else is another conversation.
      simple("b", { Subject: "Presupuesto de mañana", From: "eva@example.test" }),
      // A used Message-ID is not the same message.
      simple("c", { "Message-ID": first, Subject: "Suplantado" }),
    );
    assertEquals(await api.syncChannel(id), { synced: 3, threads: 2 });
    const all = await threads(db, id);
    assertEquals(all.find((t) => String(t._id) === String(thread._id)).messageCount, 2);
    assertEquals(all.length, 4);
  },
);

test(
  "STARTTLS, and sending: headers cannot be injected, an answer says what it answers",
  1,
  async ({ mail: [api], db, channel }) => {
    const user = newUser();
    const original = `<q${crypto.randomUUID()}@example.test>`;
    await deliver(user, simple(1, { "Message-ID": original }));
    const id = await channel(user, {
      imapPort: IMAP_STARTTLS,
      imapTls: "starttls",
      name: "Ventas\r\nBcc: x@evil.test",
    });
    assertEquals(await api.syncChannel(id), { synced: 1, threads: 1 });
    const [thread] = await threads(db, id);

    const tag = crypto.randomUUID();
    const sent = await api.sendEmail(
      id,
      ["marta@example.test"],
      `Re: ${tag}\r\nBcc: x@evil.test`,
      "Va adjunto\n.\nfin",
      "<p>Va adjunto</p>",
      String(thread._id),
    );
    const found = await (await fetch(`${MAILPIT}/api/v1/search?query=${tag}`)).json();
    assertEquals(found.messages.length, 1);
    const got = found.messages[0];
    assertEquals([got.To.map((t: any) => t.Address), got.Bcc, got.Cc], [
      ["marta@example.test"],
      null,
      null,
    ]);
    const headers = await (await fetch(`${MAILPIT}/api/v1/message/${got.ID}/headers`)).json();
    assertEquals(headers["In-Reply-To"], [original]);
    assertEquals(headers["Message-Id"] ?? headers["Message-ID"], [sent.messageId]);
    assertEquals(headers.Bcc, undefined);
    const full = await (await fetch(`${MAILPIT}/api/v1/message/${got.ID}`)).json();
    assertEquals(full.Text.replaceAll("\r\n", "\n").trim(), "Va adjunto\n.\nfin");
    assertEquals((await threads(db, id))[0].messageCount, 2);

    // Its answer comes back into the same conversation.
    await deliver(user, simple(2, { "In-Reply-To": sent.messageId, Subject: "gracias" }));
    assertEquals(await api.syncChannel(id), { synced: 1, threads: 0 });
  },
);

test(
  "refusals: password, certificate and private addresses, without the password anywhere",
  1,
  async ({ mail: [api], db, channel }) => {
    const user = newUser();
    const state = async (id: string) =>
      (await db.collection("EmailChannel").find({}).toArray()).find((c) => String(c._id) === id)!;

    const wrong = await channel(user, { credentials: { user, password: "not-the-password" } });
    const e = await assertRejects(() => api.syncChannel(wrong)) as any;
    assertEquals(e.httpStatus ?? e.status, 502);
    const row = await state(wrong);
    assertEquals(row.status, "error");
    assertStringIncludes(row.errorMsg, "did not accept the user, or its password or permission");
    assert(!row.errorMsg.includes("not-the-password"));
    await assertRejects(
      () => api.sendEmail(wrong, ["a@example.test"], "s", "b"),
      Error,
      "did not accept the user, or its password or permission",
    );
    // Written again, the mailbox works.
    await api.updateChannel(wrong, { credentials: { user, password: PASSWORD } }, MASTER);
    assertEquals(await api.syncChannel(wrong), { synced: 0, threads: 0 });
    assertEquals((await state(wrong)).status, "active");

    // The certificate is for localhost: 127.0.0.1 is another name. With implicit TLS and with STARTTLS.
    for (const imapPort of [IMAP, IMAP_STARTTLS]) {
      const bad = await channel(user, {
        imapHost: "127.0.0.1",
        smtpHost: "127.0.0.1",
        imapPort,
        imapTls: imapPort === IMAP ? "implicit" : "starttls",
      });
      await assertRejects(() => api.syncChannel(bad), Error, "certificate is not valid");
      await assertRejects(
        () => api.sendEmail(bad, ["a@example.test"], "s", "b"),
        Error,
        "certificate is not valid",
      );
    }

    // A user's: neither when it is written nor, if the name changes afterwards, when connecting.
    const own = {
      email: user,
      provider: "imap",
      imapHost: "localhost",
      credentials: { user, password: PASSWORD },
    };
    await assertRejects(
      () => api.createChannel(own, { user: { objectId: "u1" } }),
      Error,
      "non-public",
    );
    const id = await channel(user);
    await db.collection("EmailChannel").updateMany({}, { $set: { hostsTrusted: false } });
    await assertRejects(() => api.syncChannel(id), Error, "non-public");
    await assertRejects(
      () => api.sendEmail(id, ["a@example.test"], "s", "b"),
      Error,
      "non-public",
    );
  },
);

test(
  "a message over the limit is cut, not lost, and does not stop the others",
  1,
  async ({ mail: [api], db, channel }) => {
    const user = newUser();
    await deliver(
      user,
      simple(1).replace("Hola 1", ("x".repeat(998) + "\r\n").repeat(1500)),
      simple(2),
    );
    const id = await channel(user);
    assertEquals(await api.syncChannel(id), { synced: 2, threads: 2 });
    const [big, small] = await messages(db, id);
    assertEquals([big.truncated, big.bodyText.length <= 1_000_000], [true, true]);
    assert(big.bodyText.length > 900_000);
    assertEquals([small.truncated, small.bodyText.trim()], [undefined, "Hola 2"]);
  },
);

test(
  "two replicas at once file each message once",
  2,
  async ({ mail: replicas, db, channel }) => {
    const user = newUser();
    await deliver(user, ...Array.from({ length: 45 }, (_, i) => simple(i, { Subject: "Pedido" })));
    const id = await channel(user);
    const runs = await Promise.all(
      [...replicas, ...replicas].map((r: any) => r.syncChannel(id)),
    );
    assertEquals(runs.filter((r) => !r.busy).length, 1);
    assertEquals(runs.reduce((n, r) => n + r.synced, 0), 45);

    // Without the lease (as if it had ended in the middle), and from the start again: still once.
    await db.collection("EmailChannel").updateMany({}, { $unset: { syncState: 1, lastSyncAt: 1 } });
    await db.collection("EmailMessage").deleteMany({ subject: "Pedido", messageId: /^<[0-9]\./ });
    const free = setInterval(
      () => void db.collection("EmailChannel").updateMany({}, { $set: { syncLease: null } }),
      5,
    );
    try {
      await Promise.all(replicas.map((r: any) => r.syncChannel(id)));
    } finally {
      clearInterval(free);
    }
    await db.collection("EmailChannel").updateMany({}, { $set: { syncLease: null } });
    await replicas[1].syncChannel(id);
    const all = await messages(db, id);
    assertEquals([all.length, new Set(all.map((m) => m.messageId)).size], [45, 45]);
  },
);

test(
  "a mailbox the server renumbered is read again without repeating anything",
  1,
  async ({ mail: [api], db, channel }) => {
    const user = newUser();
    await deliver(user, simple(1), simple(2));
    const id = await channel(user);
    assertEquals((await api.syncChannel(id)).synced, 2);
    const done = await new Deno.Command("docker", {
      // deno-fmt-ignore
      args: ["exec", "zenith-it-dovecot", "doveadm", "mailbox", "update", "-u", user, "--uid-validity", "4242", "INBOX"],
    }).output();
    assert(done.success, new TextDecoder().decode(done.stderr));
    await deliver(user, simple(3));
    assertEquals((await api.syncChannel(id)).synced, 1);
    assertEquals((await messages(db, id)).length, 3);
    const [ch] = await db.collection("EmailChannel").find({}).toArray();
    assertStringIncludes(JSON.stringify(ch.syncState), "4242");
  },
);

testWith(
  true,
  "a mailbox that changes adapter files nothing twice, in either direction",
  2,
  async ({ mail: [own, viaEngine], db, channel }) => {
    const user = newUser();
    await deliver(user, simple(1), simple(2));
    const id = await channel(user);
    assertEquals((await own.syncChannel(id)).synced, 2);
    await deliver(user, simple(3));
    assertEquals((await viaEngine.syncChannel(id)).synced, 1);
    await deliver(user, simple(4));
    assertEquals((await own.syncChannel(id)).synced, 1);
    assertEquals(
      (await messages(db, id)).map((m) => m.subject),
      [1, 2, 3, 4].map((n) => `Pedido ${n}`),
    );
  },
  (replica) => replica === 1,
);
