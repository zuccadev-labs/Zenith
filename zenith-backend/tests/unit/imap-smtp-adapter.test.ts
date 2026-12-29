/**
 * The mail adapter of the engine against servers that misbehave, which the real ones of mail-real.test.ts do not: no
 * TLS, answers over the limit, a message that breaks the connection. And where it connects. The certificate comes from the
 * `openssl` CLI; without it the tests with TLS are skipped.
 */
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertRejects } from "@std/assert";
import { imapSmtpAdapter, MAIL_LIMITS } from "../../src/traits/email/imap-smtp.adapter.ts";
import { testCertificate } from "./_tls.ts";

const LIMITS = { ...MAIL_LIMITS, connectMs: 2000, idleMs: 2000 };
const tls = await testCertificate();

/** A server of lines: `answer` gets each one and says what to write back. Keeps what it was sent. */
function lineServer(
  greeting: string,
  answer: (line: string) => string | Uint8Array[] | null,
  secure = false,
) {
  const got: string[] = [];
  const listener = secure
    ? Deno.listenTls({ hostname: "127.0.0.1", port: 0, ...tls! })
    : Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const enc = new TextEncoder();
  const serve = async (conn: Deno.Conn) => {
    try {
      await conn.write(enc.encode(greeting));
      let rest = "";
      const dec = new TextDecoder();
      for await (const chunk of conn.readable) {
        rest += dec.decode(chunk, { stream: true });
        const lines = rest.split("\r\n");
        rest = lines.pop()!;
        for (const l of lines) {
          got.push(l);
          const out = answer(l);
          if (out === null) return;
          for (const part of typeof out === "string" ? [enc.encode(out)] : out) {
            for (let at = 0; at < part.length;) at += await conn.write(part.subarray(at));
          }
        }
      }
    } catch {
      /* the client left */
    } finally {
      try {
        conn.close();
      } catch { /* closed */ }
    }
  };
  (async () => {
    try {
      for await (const conn of listener as AsyncIterable<Deno.Conn>) serve(conn);
    } catch { /* closed, or a refused handshake */ }
  })();
  return { got, port: (listener.addr as Deno.NetAddr).port, close: () => listener.close() };
}

const channel = (extra: Record<string, unknown>): any => ({
  objectId: "c1",
  email: "ana@example.test",
  name: "Ana",
  provider: "imap",
  // The name does not resolve: whoever connects by it, and not to the checked address, fails.
  imapHost: "mail.example.test",
  smtpHost: "mail.example.test",
  resolvedHosts: { imap: ["127.0.0.1"], smtp: ["127.0.0.1"] },
  hostsTrusted: true,
  credentials: { password: "s3cret-word" },
  ...extra,
});

const net = { sanitizeOps: false, sanitizeResources: false };

Deno.test({
  name: "imap: a server without STARTTLS never sees the password",
  ...net,
  fn: async () => {
    const srv = lineServer(
      "* OK [CAPABILITY IMAP4rev1 AUTH=PLAIN] hello\r\n",
      (l) => `${l.split(" ")[0]} OK done\r\n`,
    );
    try {
      await assertRejects(
        () =>
          imapSmtpAdapter(LIMITS).fetchMessages(
            channel({ imapPort: srv.port, imapTls: "starttls" }),
            new Date(0),
          ),
        Error,
        "does not offer TLS",
      );
      assert(!srv.got.some((l) => /LOGIN|AUTHENTICATE|s3cret/i.test(l)), srv.got.join("\n"));
    } finally {
      srv.close();
    }
  },
});

Deno.test({
  name: "smtp: a server without STARTTLS sees neither the password nor the message",
  ...net,
  fn: async () => {
    const srv = lineServer(
      "220 hello\r\n",
      (l) => /^EHLO/i.test(l) ? "250-hello\r\n250 AUTH PLAIN LOGIN\r\n" : "502 no\r\n",
    );
    try {
      await assertRejects(
        () =>
          imapSmtpAdapter(LIMITS).sendMessage(
            channel({ smtpPort: srv.port, smtpTls: "starttls" }),
            ["b@example.test"],
            "s",
            "private",
          ),
        Error,
        "does not offer TLS",
      );
      assert(!srv.got.some((l) => /AUTH|MAIL FROM|private/i.test(l)), srv.got.join("\n"));
      // Not the name of this machine.
      assertEquals(srv.got[0], "EHLO example.test");
    } finally {
      srv.close();
    }
  },
});

Deno.test("imap and smtp: a user's channel connects only to checked addresses and to the ports of mail", async () => {
  const api = imapSmtpAdapter(LIMITS);
  const user = (extra: Record<string, unknown>) => channel({ hostsTrusted: false, ...extra });
  const read = (extra: Record<string, unknown>) => api.fetchMessages(user(extra), new Date(0));
  await assertRejects(() => read({ imapPort: 6379 }), Error, "imapPort must be one of");
  await assertRejects(() => read({ resolvedHosts: {} }), Error, "imapHost was not checked");
  await assertRejects(() => read({ credentials: {} }), Error, "needs credentials");
  await assertRejects(
    () => api.sendMessage(user({ smtpPort: 25 }), ["b@example.test"], "s", "b"),
    Error,
    "smtpPort must be one of",
  );
  await assertRejects(
    () => api.sendMessage(user({ email: "a@x\r\nRCPT TO:<b@x>" }), ["b@example.test"], "s", "b"),
    Error,
    "not an address",
  );
});

/** An IMAP server with one message, whose answer to a FETCH is `fetch`. */
const oneMessage = (fetch: (tag: string, line: string) => string | Uint8Array[] | null) =>
  lineServer("* OK [CAPABILITY IMAP4rev1] hello\r\n", (l) => {
    const [tag, ...rest] = l.split(" ");
    const cmd = rest.join(" ").toUpperCase();
    if (cmd.startsWith("CAPABILITY")) {
      return `* CAPABILITY IMAP4rev1\r\n${tag} OK done\r\n`;
    }
    if (cmd.startsWith("LIST") || cmd.startsWith("LSUB")) {
      return `* LIST () "/" INBOX\r\n${tag} OK done\r\n`;
    }
    if (cmd.startsWith("SELECT") || cmd.startsWith("EXAMINE")) {
      return "* 1 EXISTS\r\n* 0 RECENT\r\n* FLAGS ()\r\n* OK [UIDVALIDITY 9] ok\r\n" +
        `* OK [UIDNEXT 8] ok\r\n${tag} OK [READ-ONLY] done\r\n`;
    }
    if (cmd.startsWith("UID SEARCH")) return `* SEARCH 7\r\n${tag} OK done\r\n`;
    if (cmd.startsWith("UID FETCH")) return fetch(tag, cmd);
    return `${tag} OK done\r\n`;
  }, true);

const pages = async (api: any, ch: any, state: unknown) => {
  const got: any[] = [];
  let error: Error | undefined;
  try {
    const signal = AbortSignal.timeout(8000);
    for await (const p of api.syncMessages(ch, { state, since: new Date(0), signal })) got.push(p);
  } catch (e) {
    error = e as Error;
  }
  return { got, error };
};

Deno.test({
  name:
    "imap: an answer over the limit ends the connection, and its message is filed as unreadable at last",
  ignore: !tls,
  ...net,
  fn: async () => {
    const srv = oneMessage((_t, _l) => "* 1 FETCH (UID 7 BODY[] {2000000000}\r\n");
    const api = imapSmtpAdapter({ ...LIMITS, ca: tls!.cert });
    const ch = channel({ imapPort: srv.port, imapTls: "implicit" });
    try {
      let state: unknown = null;
      for (let times = 1; times <= 3; times++) {
        const { got, error } = await pages(api, ch, state);
        assert(error?.message.includes("passed the limit"), error?.message);
        state = got.at(-1).state;
        assertEquals(state, { uidValidity: "9", uid: 6, failing: { uid: 7, times } });
        assertEquals(got.flatMap((p) => p.messages), []);
      }
      const { got, error } = await pages(api, ch, state);
      assertEquals(error, undefined);
      const [m] = got.flatMap((p) => p.messages);
      assertEquals([m.truncated, m.subject], [true, "(correo que no se ha podido leer)"]);
      assertEquals(got.at(-1).state, { uidValidity: "9", uid: 7 });
    } finally {
      srv.close();
    }
  },
});

Deno.test({
  name: "imap: a server that hangs up keeps the position, and its words are not repeated",
  ignore: !tls,
  ...net,
  fn: async () => {
    const api = imapSmtpAdapter({ ...LIMITS, ca: tls!.cert });
    const cut = oneMessage(() => null);
    try {
      const { got, error } = await pages(
        api,
        channel({ imapPort: cut.port, imapTls: "implicit" }),
        null,
      );
      assert(error, "the cut is an error");
      assertEquals(got.at(-1).state.uid, 6);
    } finally {
      cut.close();
    }
    const echo = lineServer(
      "* OK [CAPABILITY IMAP4rev1] hello\r\n",
      (l) => `${l.split(" ")[0]} NO wrong: s3cret-word\r\n`,
      true,
    );
    try {
      const { error } = await pages(
        api,
        channel({ imapPort: echo.port, imapTls: "implicit" }),
        null,
      );
      assert(error && !error.message.includes("s3cret-word"), error?.message);
    } finally {
      echo.close();
    }
  },
});

Deno.test({
  name: "imap and smtp: a connected account signs in with its token (XOAUTH2), only under TLS",
  ignore: !tls,
  ...net,
  fn: async () => {
    const credentials = { user: "ana@example.test", accessToken: "tok-1" };
    const said = btoa("user=ana@example.test\x01auth=Bearer tok-1\x01\x01");
    const api = imapSmtpAdapter({ ...LIMITS, ca: tls!.cert });
    const imap = lineServer("* OK [CAPABILITY IMAP4rev1 AUTH=XOAUTH2 SASL-IR] hello\r\n", (l) => {
      const [tag, verb] = l.split(" ");
      if (verb === "CAPABILITY") {
        return `* CAPABILITY IMAP4rev1 AUTH=XOAUTH2 SASL-IR\r\n${tag} OK done\r\n`;
      }
      return `${tag} NO no\r\n`;
    }, true);
    const smtp = lineServer(
      "220 hello\r\n",
      (l) => /^EHLO/i.test(l) ? "250-hello\r\n250 AUTH XOAUTH2 LOGIN\r\n" : "535 no\r\n",
      true,
    );
    try {
      const at = { credentials, imapPort: imap.port, smtpPort: smtp.port };
      const mine = channel({ ...at, imapTls: "implicit", smtpTls: "implicit" });
      await assertRejects(() => api.fetchMessages(mine, new Date(0)), Error, "did not accept");
      await assertRejects(
        () => api.sendMessage(mine, ["b@example.test"], "s", "b"),
        Error,
        "did not",
      );
      assert(imap.got.some((l) => l.includes(`AUTHENTICATE XOAUTH2 ${said}`)), imap.got.join("\n"));
      assert(smtp.got.includes(`AUTH XOAUTH2 ${said}`), smtp.got.join("\n"));
    } finally {
      imap.close();
      smtp.close();
    }
  },
});
