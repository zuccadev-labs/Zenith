/** What Zenith gives engine-mail and what it makes of its answers, with a stand-in for the library. */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertRejects } from "@std/assert";
import { engineMailAdapter } from "../../src/traits/email/engine-mail.adapter.ts";
import { callEngine } from "../../src/traits/rest/channel-engines.ts";

const channel = (extra: Record<string, unknown> = {}): any => ({
  name: "Ventas",
  email: "ventas@example.test",
  provider: "imap",
  imapHost: "imap.example.test",
  smtpHost: "smtp.example.test",
  smtpPort: 587,
  resolvedHosts: { imap: ["192.0.2.1"], smtp: ["192.0.2.2"] },
  credentials: { user: "ventas", password: "secret" },
  ...extra,
});

const message = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  from: { address: "marta@example.test", name: null },
  to: [],
  cc: [],
  subject: "s",
  text: "t",
  html: null,
  messageId: `<${id}@example.test>`,
  inReplyTo: null,
  references: [],
  receivedAt: "2026-12-29T10:00:00+01:00",
  attachments: [],
  truncated: false,
  unreadable: false,
  ...extra,
});

function engine(...answers: any[]) {
  const calls: Array<{ op: string; args: any }> = [];
  return {
    calls,
    callAsync: (op: string, args: any): Promise<any> => {
      calls.push({ op, args });
      const next = answers.shift();
      return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
    },
  };
}

const page = (extra: Record<string, unknown> = {}) => ({
  messages: [],
  cursor: "c",
  more: false,
  stopped: null,
  ...extra,
});

const read = async (e: any, ch: any, state: unknown = null) => {
  const pages: any[] = [];
  const position = { state, since: new Date(0), signal: new AbortController().signal };
  for await (const p of engineMailAdapter(e).syncMessages!(ch, position)) pages.push(p);
  return pages;
};

Deno.test("engine-mail: private servers are allowed only when the operator wrote the host", async () => {
  const user = engine(page());
  await read(user, channel());
  assertEquals(user.calls[0].args.connection.allowHosts, undefined);
  assertEquals(user.calls[0].args.connection.imap, "imaps://imap.example.test:993");
  assertEquals(user.calls[0].args.connection.smtp, undefined);

  const operator = engine(page());
  await read(
    operator,
    channel({ hostsTrusted: true, imapHost: "fd00::1", imapPort: 1143, imapTls: "starttls" }),
  );
  assertEquals(operator.calls[0].args.connection.allowHosts, ["imap://[fd00::1]:1143"]);

  const port = engine();
  await assertRejects(() => read(port, channel({ imapPort: 22 })), Error, "imapPort");
  assertEquals(port.calls.length, 0);
});

Deno.test("engine-mail: a connected account goes with its token, never as a password", async () => {
  const e = engine(page());
  await read(e, channel({ credentials: { user: "ana@example.test", accessToken: "tok" } }));
  const { token, password, user } = e.calls[0].args.connection;
  assertEquals([token, password, user], ["tok", undefined, "ana@example.test"]);
});

Deno.test("engine-mail: pages go on from the cursor, and what stopped it comes after what was read", async () => {
  const e = engine(
    page({ messages: [message("1")], cursor: "a", more: true }),
    page({
      messages: [
        message("2", { from: null, subject: "", messageId: null, inReplyTo: "<1@example.test>" }),
      ],
      cursor: "b",
      stopped: { code: "bad_answer" },
    }),
  );
  const pages: any[] = [];
  const position = {
    state: { uidValidity: "1", uid: 7 }, // of Zenith's own adapter
    since: new Date(0),
    signal: new AbortController().signal,
  };
  await assertRejects(async () => {
    for await (const p of engineMailAdapter(e).syncMessages!(channel(), position)) pages.push(p);
  });
  assertEquals(e.calls.map((c) => c.args.cursor), [undefined, "a"]);
  assertEquals(pages.map((p) => p.state), [{ cursor: "a" }, { cursor: "b" }]);
  const [first, second] = pages.flatMap((p) => p.messages);
  assertEquals([first.sourceId, first.sentAt], ["1", "2026-12-29T09:00:00.000Z"]);
  assertEquals(
    [second.from, second.subject, second.messageId, second.references],
    ["desconocido@invalid", "(sin asunto)", "<2@imap.invalid>", ["<1@example.test>"]],
  );
});

Deno.test("engine-mail: a failure says what happened in our words, not the engine's", async () => {
  const send = (e: any) =>
    engineMailAdapter(e).sendMessage(channel(), ["a@example.test"], "s", "b");
  const cut = await assertRejects(
    () => send(engine(new Error("unknown_outcome: whatever the server said"))),
    Error,
    "may have been sent",
  );
  assert(!cut.message.includes("whatever"));
  for (const word of ["upstream_unavailable", "bad_certificate"]) {
    await assertRejects(
      () => send(engine(new Error(`${word}: the certificate is not valid`))),
      Error,
      "certificate is not valid for this host",
    );
  }
  await assertRejects(
    () => send(engine(new Error("bad_key: x"))),
    Error,
    "did not accept the user",
  );
  assertEquals(
    await send(engine({ messageId: "<m@example.test>", rejected: ["b@example.test"] })),
    { messageId: "<m@example.test>", rejected: ["b@example.test"] },
  );
});

Deno.test("channel engines: eight calls at once, and a stopped one keeps its place until the engine ends", async () => {
  const ends: Array<() => void> = [];
  const slow = {
    callAsync: () => new Promise<any>((r) => ends.push(() => r(1))),
  };
  const stop = new AbortController();
  const first = assertRejects(() => callEngine(slow, "x", {}, stop.signal));
  const others = Array.from({ length: 9 }, () => callEngine(slow, "x", {}));
  await new Promise((r) => setTimeout(r));
  assertEquals(ends.length, 8);
  stop.abort(new Error("late"));
  await first;
  await new Promise((r) => setTimeout(r));
  assertEquals(ends.length, 8);
  ends[0]();
  await new Promise((r) => setTimeout(r));
  assertEquals(ends.length, 9);
  while (ends.length < 10) {
    ends.forEach((end) => end());
    await new Promise((r) => setTimeout(r));
  }
  ends.forEach((end) => end());
  assertEquals(await Promise.all(others), Array(9).fill(1));
});
