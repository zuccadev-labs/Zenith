/**
 * `Zen.Cloud.httpRequest` under the egress policy (security/outbound-http.ts, outboundRequest): SSRF refusals for
 * every spelling of loopback, private, link-local and metadata addresses, redirects checked hop by hop (the
 * rebinding-style redirect from a public host to 127.0.0.1 or 169.254.169.254), credentials dropped across
 * origins, bounded responses and the timeout. `fetch` is replaced where the test needs a public host to answer;
 * a local server serves the rest with `allowPrivate`.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { cloudHttpRequest, Zen } from "../../src/core/cloud.ts";
import { outboundRequest } from "../../src/security/outbound-http.ts";

const PUBLIC_IP = "93.184.216.34";
const DNS: Record<string, string[]> = {
  "api.example": [PUBLIC_IP],
  "other.example": ["198.41.0.4"],
  "rebind.example": ["127.0.0.1"],
  "mixed.example": [PUBLIC_IP, "10.0.0.7"],
  "meta.example": ["169.254.169.254"],
  "v6local.example": ["::1"],
};
const resolve = (host: string) => Promise.resolve(DNS[host] ?? []);
const POLICY = { resolve };

type Call = {
  url: string;
  method: string;
  headers: Headers;
  body: string | null;
  signal?: AbortSignal;
};

/** Replaces fetch while `run` runs; `answer` serves each call. */
async function withFetch<T>(
  answer: (call: Call, n: number) => Response | Promise<Response>,
  run: (calls: Call[]) => Promise<T>,
): Promise<T> {
  const real = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const body = init.body == null ? null : await new Response(init.body).text();
    const call = {
      url: String(input instanceof Request ? input.url : input),
      method: init.method ?? "GET",
      headers: new Headers(init.headers),
      body,
      signal: init.signal ?? undefined,
    };
    calls.push(call);
    return await answer(call, calls.length);
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = real;
  }
}

Deno.test("httpRequest: refuses loopback, private, link-local and metadata destinations in every spelling", async () => {
  const blocked = [
    "https://127.0.0.1/",
    "https://127.1/",
    "https://2130706433/", // decimal 127.0.0.1
    "https://0x7f000001/", // hex
    "https://0177.0.0.1/", // octal
    "https://0.0.0.0/",
    "https://[::1]/",
    "https://[::]/",
    "https://[::ffff:127.0.0.1]/", // IPv4-mapped IPv6
    "https://[::ffff:7f00:1]/",
    "https://[::ffff:169.254.169.254]/",
    "https://169.254.169.254/latest/meta-data/",
    "https://[fd00:ec2::254]/", // AWS metadata over IPv6
    "https://10.0.0.1/",
    "https://192.168.1.1/",
    "https://172.16.0.1/",
    "https://100.64.0.1/",
    "https://[fe80::1]/",
    "https://rebind.example/", // a name that resolves to loopback
    "https://mixed.example/", // one private address among public ones
    "https://meta.example/",
    "https://v6local.example/",
    "https://nowhere.example/", // does not resolve
    "http://api.example/", // http without allowHttp
    "ftp://api.example/",
    "file:///etc/passwd",
    "https://user:pw@api.example/",
  ];
  await withFetch(() => new Response("reached"), async (calls) => {
    for (const url of blocked) {
      await assertRejects(
        () => cloudHttpRequest({ url }, POLICY),
        Error,
        "egress policy",
        url,
      );
    }
    assertEquals(calls.length, 0, "no refused destination was ever contacted");
  });
});

Deno.test("httpRequest: a public host answers with Parse's shape plus bytes and json()", async () => {
  await withFetch(
    (c) =>
      Response.json({ ok: true, got: c.body && JSON.parse(c.body) }, {
        status: 201,
        headers: { "x-test": "1" },
      }),
    async (calls) => {
      const r = await cloudHttpRequest({
        url: "https://api.example/v1/items",
        method: "post",
        params: { q: "a b", n: 2 },
        body: { name: "ñ" },
      }, POLICY);
      assertEquals(r.status, 201);
      assertEquals(r.headers["x-test"], "1");
      assertEquals(r.data, { ok: true, got: { name: "ñ" } });
      assertEquals(r.json(), r.data);
      assertEquals(new TextDecoder().decode(r.bytes), r.text);
      assertEquals(r.buffer, r.bytes);
      assertEquals([r.redirected, r.url], [false, "https://api.example/v1/items?q=a+b&n=2"]);
      assertEquals(calls[0].method, "POST");
      assertEquals(calls[0].headers.get("content-type"), "application/json");
    },
  );
});

Deno.test("httpRequest: redirects are not followed by default (as in Parse)", async () => {
  await withFetch(
    () => new Response(null, { status: 302, headers: { location: "https://127.0.0.1/" } }),
    async (calls) => {
      const r = await cloudHttpRequest({ url: "https://api.example/" }, POLICY);
      assertEquals(r.status, 302);
      assertEquals(calls.length, 1);
    },
  );
});

Deno.test("httpRequest: every redirect hop is checked again (rebinding-style redirects to internal hosts)", async () => {
  const targets = [
    "https://127.0.0.1/admin",
    "https://169.254.169.254/latest/meta-data/iam/",
    "https://[::1]/",
    "https://0.0.0.0/",
    "https://2130706433/",
    "https://[::ffff:127.0.0.1]/",
    "https://rebind.example/",
    "/../../internal", // relative: same host, allowed host, so it passes the check
    "http://api.example/", // https → http downgrade
    "ftp://api.example/",
  ];
  for (const location of targets) {
    await withFetch(
      (_c, n) =>
        n === 1
          ? new Response(null, { status: 302, headers: { location } })
          : new Response("inner", { status: 200 }),
      async (calls) => {
        const run = () =>
          cloudHttpRequest({ url: "https://api.example/start", followRedirects: true }, POLICY);
        if (location.startsWith("/")) {
          const r = await run();
          assertEquals([r.status, r.redirected, calls.length], [200, true, 2]);
          assertEquals(new URL(calls[1].url).hostname, "api.example");
        } else {
          await assertRejects(run, Error, "egress policy", location);
          assertEquals(calls.length, 1, `${location} was never contacted`);
        }
      },
    );
  }
});

Deno.test("httpRequest: redirect limits, credentials dropped across origins, 303 becomes GET", async () => {
  // A loop stops at maxRedirects and returns the last redirect.
  await withFetch(
    (_c, n) =>
      new Response(null, { status: 307, headers: { location: `https://api.example/${n}` } }),
    async (calls) => {
      const r = await cloudHttpRequest(
        { url: "https://api.example/0", followRedirects: true, maxRedirects: 3 },
        POLICY,
      );
      assertEquals([r.status, calls.length], [307, 4]);
      // At most 10, whatever is asked.
      calls.length = 0;
      await cloudHttpRequest(
        { url: "https://api.example/0", followRedirects: true, maxRedirects: 1000 },
        POLICY,
      );
      assertEquals(calls.length, 11);
    },
  );
  await withFetch(
    (c) =>
      c.url.startsWith("https://api.example/")
        ? new Response(null, { status: 303, headers: { location: "https://other.example/done" } })
        : new Response("done"),
    async (calls) => {
      const r = await cloudHttpRequest({
        url: "https://api.example/form",
        method: "POST",
        body: "a=1",
        headers: { Authorization: "Bearer secret", Cookie: "s=1", "X-Keep": "yes" },
        followRedirects: true,
      }, POLICY);
      assertEquals([r.status, r.text, r.url], [200, "done", "https://other.example/done"]);
      assertEquals(calls[1].method, "GET");
      assertEquals(calls[1].body, null);
      assertEquals(calls[1].headers.get("authorization"), null);
      assertEquals(calls[1].headers.get("cookie"), null);
      assertEquals(calls[1].headers.get("x-keep"), "yes");
    },
  );
  // Same origin keeps the credentials.
  await withFetch(
    (_c, n) =>
      n === 1
        ? new Response(null, { status: 308, headers: { location: "/next" } })
        : new Response("ok"),
    async (calls) => {
      await cloudHttpRequest({
        url: "https://api.example/a",
        method: "PUT",
        body: "x",
        headers: { Authorization: "Bearer t" },
        followRedirects: true,
      }, POLICY);
      assertEquals(calls[1].method, "PUT");
      assertEquals(calls[1].body, "x");
      assertEquals(calls[1].headers.get("authorization"), "Bearer t");
    },
  );
});

Deno.test("httpRequest: responses past the size limit are refused, declared or streamed", async () => {
  await withFetch(
    () => new Response("x".repeat(2048), { headers: { "content-length": "2048" } }),
    async () => {
      await assertRejects(
        () => cloudHttpRequest({ url: "https://api.example/", maxResponseBytes: 1024 }, POLICY),
        Error,
        "larger than 1024",
      );
    },
  );
  await withFetch(
    () =>
      new Response(
        new ReadableStream({
          pull(c) {
            c.enqueue(new Uint8Array(4096));
          },
        }),
      ),
    async () => {
      await assertRejects(
        () => cloudHttpRequest({ url: "https://api.example/", maxResponseBytes: 10_000 }, POLICY),
        Error,
        "larger than 10000",
      );
    },
  );
});

Deno.test("httpRequest: a host that does not answer in time fails with a timeout", async () => {
  await withFetch(
    (c) =>
      new Promise<Response>((_res, rej) => {
        // Answers only when the request is aborted.
        c.signal?.addEventListener("abort", () => rej(c.signal?.reason));
      }),
    async () => {
      await assertRejects(
        () => cloudHttpRequest({ url: "https://api.example/", timeoutMs: 50 }, POLICY),
        Error,
        "within 50 ms",
      );
    },
  );
});

Deno.test("httpRequest: options are validated", async () => {
  await assertRejects(() => cloudHttpRequest({ url: "" }, POLICY), Error, "url is required");
  await assertRejects(() => cloudHttpRequest({ url: "nope" }, POLICY), Error, "valid URL");
  for (const timeoutMs of [0, -1, 1.5, Number.NaN]) {
    await assertRejects(
      () => cloudHttpRequest({ url: "https://api.example/", timeoutMs }, POLICY),
      Error,
      "timeoutMs",
    );
  }
});

Deno.test({
  name: "httpRequest: a real local server, reached only with allowPrivate (development)",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ac = new AbortController();
    const server = Deno.serve(
      { hostname: "127.0.0.1", port: 0, signal: ac.signal, onListen: () => {} },
      (req) =>
        new URL(req.url).pathname === "/go"
          ? new Response(null, { status: 302, headers: { location: "/json" } })
          : Response.json({ path: new URL(req.url).pathname }),
    );
    const base = `http://127.0.0.1:${server.addr.port}`;
    try {
      // The default policy refuses it (http and loopback).
      await assertRejects(() => Zen.Cloud.httpRequest({ url: `${base}/json` }), Error, "egress");
      const dev = { allowHttp: true, allowPrivate: true };
      const r = await cloudHttpRequest({ url: `${base}/go`, followRedirects: true }, dev);
      assertEquals([r.status, r.data, r.redirected], [200, { path: "/json" }, true]);
      const direct = await outboundRequest(`${base}/json`, {}, dev);
      assert(direct.body.length > 0);
    } finally {
      ac.abort();
      await server.finished;
    }
  },
});
