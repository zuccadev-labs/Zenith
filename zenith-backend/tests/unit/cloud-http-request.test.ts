/**
 * `Zen.Cloud.httpRequest` under the egress policy (security/outbound-http.ts, outboundRequest): SSRF refusals for
 * every spelling of loopback, private, link-local and metadata addresses, redirects checked hop by hop (the
 * rebinding-style redirect from a public host to 127.0.0.1 or 169.254.169.254), credentials dropped across
 * origins, bounded responses and the timeout. `fetch` is replaced where the test needs a public host to answer;
 * a local server serves the rest with `allowPrivate`.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { cloudHttpRequest, Zen } from "../../src/core/cloud.ts";
import {
  OutboundBlockedError,
  outboundRequest,
  safeFetch,
} from "../../src/security/outbound-http.ts";
import { cloudEgressPolicy } from "../../src/core/cloud.ts";
import {
  isMetadataAddress,
  isPublicAddress,
  LINK_LOCAL_RANGES,
  METADATA_RANGES,
  NON_PUBLIC_RANGES,
  parseCidr,
} from "../../src/core/net.ts";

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
        headers: {
          Authorization: "Bearer secret",
          Cookie: "s=1",
          "X-Api-Key": "k",
          "PRIVATE-TOKEN": "glpat",
          "X-Parse-Master-Key": "mk",
          "Zen-Internal-Token": "jwt",
          "Zen-Session-Token": "r:s",
          Accept: "application/json",
          "User-Agent": "inv/1",
        },
        followRedirects: true,
      }, POLICY);
      assertEquals([r.status, r.text, r.url], [200, "done", "https://other.example/done"]);
      assertEquals(calls[1].method, "GET");
      assertEquals(calls[1].body, null);
      assertEquals(calls[1].headers.get("authorization"), null);
      assertEquals(calls[1].headers.get("cookie"), null);
      // Another origin gets only the safelisted headers: any other may be a credential.
      assertEquals([...calls[1].headers.keys()].sort(), ["accept", "user-agent"]);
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

Deno.test("httpRequest: a 307/308 to another origin is not followed with the body", async () => {
  await withFetch(
    (_c, n) =>
      n === 1
        ? new Response(null, { status: 307, headers: { location: "https://other.example/x" } })
        : new Response("got it"),
    async (calls) => {
      await assertRejects(
        () =>
          cloudHttpRequest({
            url: "https://api.example/upload",
            method: "POST",
            body: { secret: "payload" },
            followRedirects: true,
          }, POLICY),
        Error,
        "resends the body",
      );
      assertEquals(calls.length, 1);
    },
  );
});

Deno.test("httpRequest: Parse's data is the text when the body is not JSON", async () => {
  await withFetch(() => new Response("plain words"), async () => {
    const r = await cloudHttpRequest({ url: "https://api.example/" }, POLICY);
    assertEquals([r.text, r.data], ["plain words", "plain words"]);
  });
});

Deno.test("httpRequest: refusals name no resolved address; the log keeps it", async () => {
  const warn = console.warn;
  const logged: string[] = [];
  console.warn = (...a: unknown[]) => logged.push(a.map(String).join(" "));
  try {
    await withFetch(() => new Response(""), async () => {
      const e = await assertRejects(
        () => cloudHttpRequest({ url: "https://rebind.example/" }, POLICY),
        Error,
      );
      assertEquals(e.message.includes("127.0.0.1"), false);
    });
  } finally {
    console.warn = warn;
  }
  assert(logged.some((l) => l.includes("127.0.0.1")), "the address is in the log");
});

Deno.test("outbound: IPv4-compatible, IPv4-mapped and site-local IPv6 are not public", async () => {
  for (const url of ["https://[::7f00:1]/", "https://[::a9fe:a9fe]/", "https://[fec0::1]/"]) {
    await assertRejects(
      () => outboundRequest(url, {}, POLICY),
      OutboundBlockedError,
      "non-public",
      url,
    );
  }
});

Deno.test("outbound: the deadline bounds the DNS lookup too", async () => {
  let aborted = false;
  const slow = (_h: string, signal?: AbortSignal) =>
    new Promise<string[]>((_r, rej) => {
      signal?.addEventListener("abort", () => {
        aborted = true;
        rej(signal.reason);
      });
    });
  const started = Date.now();
  await assertRejects(() =>
    outboundRequest("https://slow.example/", {}, { resolve: slow, timeoutMs: 50 })
  );
  assert(aborted, "the resolver got the abort");
  assert(Date.now() - started < 2000);
});

Deno.test("outbound: cloud metadata is refused even in development or when listed", async () => {
  for (
    const policy of [
      { allowPrivate: true, allowHttp: true, resolve },
      { allowHosts: ["169.254.169.254", "http://169.254.169.254", "169.254.0.0/16"], resolve },
      { allowHosts: ["meta.example", "http://meta.example"], resolve },
    ]
  ) {
    for (
      const url of [
        "https://169.254.169.254/",
        "http://169.254.169.254/",
        "https://meta.example/",
        "https://[fd00:ec2::254]/",
      ]
    ) {
      await withFetch(() => new Response("creds"), async (calls) => {
        await assertRejects(
          () => outboundRequest(url, {}, policy),
          OutboundBlockedError,
          undefined,
          url,
        );
        assertEquals(calls.length, 0);
      });
    }
  }
});

Deno.test("egress policy: ALLOW_PRIVATE is ignored in production; ALLOW_HOSTS is read in both", () => {
  const saved = ["ZENITH_EGRESS_ALLOW_PRIVATE", "ZENITH_EGRESS_ALLOW_HOSTS"].map((
    k,
  ) => [k, Deno.env.get(k)]);
  const warn = console.warn;
  console.warn = () => {};
  try {
    Deno.env.set("ZENITH_EGRESS_ALLOW_PRIVATE", "1");
    Deno.env.set("ZENITH_EGRESS_ALLOW_HOSTS", "http://127.0.0.1:1337, rdap.internal ,10.0.4.0/24");
    assertEquals(cloudEgressPolicy(false).allowPrivate, true);
    const prod = cloudEgressPolicy(true);
    assertEquals([prod.allowPrivate, prod.allowHttp], [false, false]);
    assertEquals(prod.allowHosts, ["http://127.0.0.1:1337", "rdap.internal", "10.0.4.0/24"]);
  } finally {
    console.warn = warn;
    for (const [k, v] of saved) v === undefined ? Deno.env.delete(k!) : Deno.env.set(k!, v);
  }
});

Deno.test("egress allowlist: bare hosts and CIDRs reach private addresses over https only", async () => {
  const dns = (h: string) =>
    Promise.resolve(
      ({ "rdap.internal": ["10.0.4.7"], "other.internal": ["10.0.9.9"] } as Record<
        string,
        string[]
      >)[h] ?? [],
    );
  const policy = { resolve: dns, allowHosts: ["rdap.internal", "10.0.4.0/24"] };
  await withFetch(() => new Response("ok"), async (calls) => {
    assertEquals((await outboundRequest("https://rdap.internal/x", {}, policy)).status, 200);
    assertEquals((await outboundRequest("https://10.0.4.20/", {}, policy)).status, 200);
    for (
      const url of [
        "http://rdap.internal/x",
        "http://10.0.4.20/",
        "https://other.internal/",
        "https://10.0.5.1/",
      ]
    ) {
      await assertRejects(
        () => outboundRequest(url, {}, policy),
        OutboundBlockedError,
        undefined,
        url,
      );
    }
    assertEquals(calls.length, 2);
  });
});

Deno.test({
  name:
    "egress allowlist: an exact http loopback origin passes (production); another port or host does not",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const ac = new AbortController();
    const server = Deno.serve(
      { hostname: "127.0.0.1", port: 0, signal: ac.signal, onListen: () => {} },
      (req) =>
        Response.json({
          fn: new URL(req.url).pathname,
          session: req.headers.get("x-parse-session-token"),
        }),
    );
    const port = server.addr.port;
    const origin = `http://127.0.0.1:${port}`;
    // What the inventory micro-app does: call the engine itself with the caller's session.
    const policy = { allowHosts: [origin] };
    try {
      const r = await cloudHttpRequest({
        url: `${origin}/functions/sup_list`,
        method: "POST",
        headers: { "X-Parse-Session-Token": "r:caller" },
        body: {},
      }, policy);
      assertEquals([r.status, r.data], [200, { fn: "/functions/sup_list", session: "r:caller" }]);
      for (
        const url of [
          `http://127.0.0.1:${port + 1}/functions/x`, // another port
          `http://localhost:${port}/functions/x`, // another host name
          `https://127.0.0.1:${port}/functions/x`, // another scheme
          `http://127.0.0.2:${port}/functions/x`, // another loopback address
          `http://[::1]:${port}/functions/x`,
        ]
      ) {
        await assertRejects(() => cloudHttpRequest({ url }, policy), Error, "egress policy", url);
      }
    } finally {
      ac.abort();
      await server.finished;
    }
  },
});

Deno.test("net: every non-public, metadata and link-local range parses (none silently dropped)", () => {
  for (const r of [...NON_PUBLIC_RANGES, ...METADATA_RANGES, ...LINK_LOCAL_RANGES]) {
    assert(parseCidr(r), `${r} does not parse`);
  }
  // IPv4-translated (::ffff:0:a.b.c.d) is not public; new metadata endpoints are metadata.
  assertEquals(isPublicAddress("::ffff:0:a00:1"), false);
  for (const ip of ["169.254.170.23", "fd20:ce::254", "fd00:ec2::254", "169.254.169.254"]) {
    assert(isMetadataAddress(ip), ip);
  }
});

Deno.test("egress allowlist: an IPv6 host entry keeps its port apart from the address", async () => {
  const policy = { resolve, allowHosts: ["[fd00::1]:8443"] };
  await withFetch(() => new Response("ok"), async (calls) => {
    assertEquals((await outboundRequest("https://[fd00::1]:8443/", {}, policy)).status, 200);
    // fd00::1:8443 is another address; [fd00::1] on 443 is another port.
    for (const url of ["https://[fd00::1:8443]/", "https://[fd00::1]/"]) {
      await assertRejects(
        () => outboundRequest(url, {}, policy),
        OutboundBlockedError,
        undefined,
        url,
      );
    }
    const bare = { resolve, allowHosts: ["fd00::1:8443"] };
    assertEquals((await outboundRequest("https://[fd00::1:8443]/", {}, bare)).status, 200);
    await assertRejects(
      () => outboundRequest("https://[fd00::1]:8443/", {}, bare),
      OutboundBlockedError,
    );
    assertEquals(calls.length, 2);
  });
});

Deno.test("egress allowlist: wide CIDRs are ignored; a CIDR covers a name only when all its addresses fall in it", async () => {
  const warn = console.warn;
  const warnings: string[] = [];
  console.warn = (...a: unknown[]) => warnings.push(a.map(String).join(" "));
  const dns = (h: string) =>
    Promise.resolve(
      ({
        "inside.internal": ["10.0.4.7", "10.0.4.8"],
        "half.internal": ["10.0.4.7", PUBLIC_IP],
        "split.internal": ["10.0.4.7", "10.0.9.9"],
      } as Record<string, string[]>)[h] ?? [],
    );
  try {
    await withFetch(() => new Response("ok"), async (calls) => {
      for (const wide of ["0.0.0.0/0", "10.0.0.0/7", "::/0", "fd00::/16"]) {
        const url = wide.includes(":") ? "https://[fd00::9]/" : "https://10.0.4.7/";
        await assertRejects(
          () => outboundRequest(url, {}, { resolve: dns, allowHosts: [wide] }),
          OutboundBlockedError,
          undefined,
          wide,
        );
        assert(warnings.some((w) => w.includes(wide)), `warned about ${wide}`);
      }
      const policy = { resolve: dns, allowHosts: ["10.0.4.0/24", "fd00:1::/48"] };
      assertEquals((await outboundRequest("https://inside.internal/", {}, policy)).status, 200);
      assertEquals((await outboundRequest("https://[fd00:1::5]/", {}, policy)).status, 200);
      for (const url of ["https://half.internal/", "https://split.internal/"]) {
        await assertRejects(
          () => outboundRequest(url, {}, policy),
          OutboundBlockedError,
          undefined,
          url,
        );
      }
      assertEquals(calls.length, 2);
    });
  } finally {
    console.warn = warn;
  }
});

Deno.test("egress allowlist: link-local opens only with an exact origin, metadata never", async () => {
  const dns = (h: string) =>
    Promise.resolve(({ "ll.internal": ["169.254.10.10"] } as Record<string, string[]>)[h] ?? []);
  await withFetch(() => new Response("ok"), async (calls) => {
    for (
      const [url, allowHosts] of [
        ["https://169.254.10.10/", ["169.254.0.0/16"]],
        ["https://169.254.10.10/", ["169.254.10.10"]],
        ["https://ll.internal/", ["ll.internal"]],
        ["https://[fe80::1]/", ["fe80::/10"]],
        ["https://[fe80::1]/", ["fe80::1"]],
        ["https://169.254.170.23/", ["https://169.254.170.23"]],
        ["https://[fd20:ce::254]/", ["https://[fd20:ce::254]"]],
      ] as const
    ) {
      await assertRejects(
        () => outboundRequest(url, {}, { resolve: dns, allowHosts: [...allowHosts] }),
        OutboundBlockedError,
        undefined,
        `${url} ${allowHosts}`,
      );
    }
    assertEquals(
      (await outboundRequest("https://169.254.10.10/", {}, {
        resolve: dns,
        allowHosts: ["https://169.254.10.10"],
      })).status,
      200,
    );
    assertEquals(calls.length, 1);
  });
});

Deno.test("egress with allowPrivate: Cloud Code refuses a name DNS cannot resolve; operator targets leave it to fetch", async () => {
  await withFetch(() => new Response("ok"), async (calls) => {
    // Zen.Cloud.httpRequest is strict, even in development.
    await assertRejects(
      () => cloudHttpRequest({ url: "https://nowhere.example/" }, { resolve, allowPrivate: true }),
      Error,
      "does not resolve",
    );
    assertEquals(calls.length, 0);
    // Shipping, webhooks and hooks (operator-configured): a name only in /etc/hosts, or a DNS outage, reaches fetch.
    const operator = { resolve, allowPrivate: true };
    assertEquals((await outboundRequest("https://nowhere.example/", {}, operator)).status, 200);
    assertEquals((await safeFetch("https://nowhere.example/", {}, operator)).status, 200);
    // ...but never the metadata: a literal address, or a name DNS resolves to one.
    for (
      const url of ["https://169.254.169.254/", "https://meta.example/", "https://[fd00:ec2::254]/"]
    ) {
      await assertRejects(() => safeFetch(url, {}, operator), OutboundBlockedError, undefined, url);
    }
    await assertRejects(
      () => outboundRequest("https://nowhere.example/", {}, { ...operator, strictDns: true }),
      OutboundBlockedError,
      "does not resolve",
    );
    // localhost is loopback without asking DNS (RFC 6761).
    assertEquals(
      (await cloudHttpRequest({ url: "http://localhost:9/" }, {
        allowPrivate: true,
        allowHttp: true,
      })).status,
      200,
    );
    assertEquals(calls.length, 3);
  });
});
