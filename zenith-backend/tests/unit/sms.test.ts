/**
 * The sms piece: what stops a message before it costs money (countries, limits), and what Twilio and an HTTP endpoint
 * receive and answer, on local servers. Nothing here reaches Twilio.
 */
import { assert, assertEquals, assertRejects, assertThrows } from "@std/assert";
import { type SmsConfig, smsSettings, SmsTrait } from "../../src/traits/sms/sms.trait.ts";
import {
  type SmsMessage,
  type SmsProvider,
  smsProvider,
  SmsProviderError,
} from "../../src/traits/sms/providers.ts";
import { ZenithError } from "../../src/core/errors.ts";
import { fakeDb } from "./_fake_db.ts";

const ES = "+34600000001";

function piece(config: Partial<SmsConfig> = {}, db = fakeDb()) {
  const sent: SmsMessage[] = [];
  const provider: SmsProvider = {
    name: "double",
    send: (m) => {
      sent.push(m);
      return Promise.resolve({ id: `m${sent.length}` });
    },
  };
  // deno-lint-ignore no-explicit-any
  const { sms } = (SmsTrait as any).create({ traits: { db } });
  sms.configure({ provider, countries: { "+34": 100 }, ...config }, { appId: "a" });
  const send = (to: string, text = "hola") => sms.send({ to, text });
  return { sms, send, sent, db };
}

const code = async (p: Promise<unknown>) => (await assertRejects(() => p, ZenithError)).code;

Deno.test("sms: a message goes out with the number normalized, and its count has a hash instead of it", async () => {
  const a = piece();
  assertEquals(await a.send("+34 600-00.00 (01)", "Tu pedido está en camino"), { id: "m1" });
  assertEquals(a.sent, [{ to: ES, text: "Tu pedido está en camino" }]);
  const rows = JSON.stringify(a.db.rows["_SmsUsage"]);
  assert(!rows.includes("600000001"));
});

Deno.test("sms: only the open countries, and the longest prefix decides", async () => {
  const a = piece({ countries: { "+1": 5, "+1876": 0, "+34": 5 } });
  await a.send("+12025550100");
  assertEquals(await code(a.send("+18765550100")), 119);
  assertEquals(await code(a.send("+447700900100")), 119);
  assertEquals(a.sent.length, 1);
});

Deno.test("sms: a number gets 5 an hour by default, and a refused one does not use up its country", async () => {
  const a = piece({ countries: { "+34": 6 } });
  for (let i = 0; i < 5; i++) await a.send(ES);
  for (let i = 0; i < 3; i++) assertEquals(await code(a.send(ES)), 155);
  await a.send("+34600000002");
  // The sixth of the day in the country was the last one.
  assertEquals(await code(a.send("+34600000003")), 155);
  assertEquals(a.sent.length, 6);
});

Deno.test("sms: at once and on two replicas, the limits hold exactly", async () => {
  const db = fakeDb();
  const [a, b] = [piece({ countries: { "+34": 7 } }, db), piece({ countries: { "+34": 7 } }, db)];
  await Promise.allSettled(
    Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).send(`+346000001${10 + i}`)),
  );
  assertEquals(a.sent.length + b.sent.length, 7);
});

Deno.test("sms: a row another request opens between the update and the read is not a full one", async () => {
  const db = fakeDb();
  const other = piece({}, db);
  let first = true;
  const a = piece({}, {
    ...db,
    updateIf: async (...args: Parameters<typeof db.updateIf>) => {
      const done = await db.updateIf(...args);
      if (first) {
        first = false;
        await other.send(ES);
      }
      return done;
    },
  });
  await a.send(ES);
  assertEquals([a.sent.length, other.sent.length], [1, 1]);
});

Deno.test("sms: a number or a text that is not valid is refused before counting", async () => {
  const a = piece();
  for (
    const to of ["600000001", "+0600000001", "+34", "+34600000001x", "+34600000001,+34600000002"]
  ) {
    assertEquals(await code(a.send(to)), 142, to);
  }
  assertEquals(await code(a.send(ES, " ")), 142);
  assertEquals(await code(a.send(ES, "x".repeat(1601))), 142);
  assertEquals(a.db.rows["_SmsUsage"], undefined);
});

Deno.test("sms: without the count there is no message", async () => {
  const db = fakeDb();
  const a = piece({}, { ...db, updateIf: () => Promise.reject(new Error("db down")) });
  await assertRejects(() => a.send(ES), Error, "db down");
  assertEquals(a.sent, []);
});

Deno.test("sms: a provider's failure is an error, never a sent message, and it does not say what failed", async () => {
  const failing = (e: Error) =>
    piece({ provider: { name: "bad", send: () => Promise.reject(e) } }).send(ES);
  assertEquals(await code(failing(new SmsProviderError("no", "recipient"))), 142);
  assertEquals(await code(failing(new SmsProviderError("no"))), 100);
  const e = await assertRejects(() => failing(new Error("secret host")), ZenithError);
  assert(!e.message.includes("secret"));
});

Deno.test("sms: a configuration without open countries or without its credential stops the boot", () => {
  const twilio = { type: "twilio", accountSid: `AC${"a".repeat(32)}`, from: "+15550100" } as const;
  const read = (c: Partial<SmsConfig> | undefined, env: Record<string, string> = {}) => () =>
    smsSettings(c && { provider: twilio, countries: { "+34": 1 }, ...c }, {
      appId: "a",
      env: (n) => env[n],
    });
  const ok = { TWILIO_AUTH_TOKEN: "t" };
  read({}, ok)();
  assertThrows(read(undefined), Error, "no `sms`");
  assertThrows(read({}), Error, "TWILIO_AUTH_TOKEN");
  assertThrows(read({ countries: {} }, ok), Error, "at least one country");
  assertThrows(read({ countries: { "+34": 0 } }, ok), Error, "at least one country");
  assertThrows(read({ countries: { ES: 5 } }, ok), Error, "prefix");
  assertThrows(read({ perNumber: { hour: -1 } }, ok), Error, "perNumber");
  assertThrows(read({ provider: { ...twilio, from: undefined } }, ok), Error, "one of");
  assertThrows(
    read({ provider: { ...twilio, messagingServiceSid: "MG1" } }, ok),
    Error,
    "one of",
  );
  assertThrows(read({ provider: { ...twilio, accountSid: "x" } }, ok), Error, "accountSid");
  assertThrows(read({ provider: { type: "other" } as never }, ok), Error, "twilio | http");
});

/** A server that records what it gets and answers `answer`. */
async function server(
  answer: () => Response,
  fn: (base: string, got: string[][]) => Promise<void>,
) {
  const got: string[][] = [];
  const s = Deno.serve({ hostname: "127.0.0.1", port: 0, onListen: () => {} }, async (req) => {
    got.push([
      new URL(req.url).pathname,
      req.headers.get("authorization") ?? "",
      await req.text(),
    ]);
    return answer();
  });
  try {
    await fn(`http://127.0.0.1:${s.addr.port}`, got);
  } finally {
    await s.shutdown();
  }
}
const local = { allowHttp: true, allowPrivate: true };

Deno.test("sms: twilio gets the form and the credentials it documents, and its refusals are told apart", async () => {
  const sid = `AC${"0".repeat(32)}`;
  let answer = () => Response.json({ sid: "SM1" }, { status: 201 });
  await server(() => answer(), async (base, got) => {
    const make = (extra: Record<string, string>) =>
      smsProvider({ type: "twilio", accountSid: sid, ...extra }, {
        env: () => "token",
        twilio: { base, policy: local },
      });
    assertEquals(await make({ from: "+15550100" }).send({ to: ES, text: "a & b" }), { id: "SM1" });
    assertEquals(got[0], [
      `/2010-04-01/Accounts/${sid}/Messages.json`,
      `Basic ${btoa(`${sid}:token`)}`,
      "To=%2B34600000001&Body=a+%26+b&From=%2B15550100",
    ]);
    const key = `SK${"1".repeat(32)}`;
    await make({ messagingServiceSid: "MG1", apiKeySid: key }).send({ to: ES, text: "x" });
    assertEquals(got[1][1], `Basic ${btoa(`${key}:token`)}`);
    assertEquals(got[1][2], "To=%2B34600000001&Body=x&MessagingServiceSid=MG1");

    const kind = async () =>
      (await assertRejects(
        () => make({ from: "+15550100" }).send({ to: ES, text: "x" }),
        SmsProviderError,
      )).kind;
    answer = () => Response.json({ code: 21610, message: "unsubscribed" }, { status: 400 });
    assertEquals(await kind(), "recipient");
    answer = () => Response.json({ code: 20003, message: "auth" }, { status: 401 });
    assertEquals(await kind(), "provider");
  });
});

Deno.test("sms: the HTTP provider posts JSON with its header, and cannot reach a private address", async () => {
  await server(() => Response.json({ id: "x1" }), async (base, got) => {
    const config = { type: "http", url: `${base}/sms`, authorizationEnv: "SMS_AUTH" } as const;
    const env = () => "Bearer k";
    const open = smsProvider(config, { env, policy: local });
    assertEquals(await open.send({ to: ES, text: "hola" }), { id: "x1" });
    assertEquals(got[0], ["/sms", "Bearer k", JSON.stringify({ to: ES, text: "hola" })]);
    const guarded = smsProvider(config, { env });
    await assertRejects(() => guarded.send({ to: ES, text: "hola" }), SmsProviderError);
    assertEquals(got.length, 1);
  });
  await server(() => new Response("no", { status: 500 }), async (base) => {
    const p = smsProvider({ type: "http", url: base }, { policy: local });
    await assertRejects(() => p.send({ to: ES, text: "hola" }), SmsProviderError);
  });
});
