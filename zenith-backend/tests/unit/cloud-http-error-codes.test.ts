/**
 * `Zen.Cloud.httpRequest` failures carry a stable `code` (CloudHttpError): callers branch on it instead of the
 * message. A response past `maxResponseBytes` throws `too_large` (never a truncated body), whether the length is
 * declared or the stream runs over.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  CLOUD_HTTP_ERROR_CODES,
  CloudHttpError,
  type CloudHttpErrorCode,
  cloudHttpRequest,
} from "../../src/core/cloud.ts";

const DNS: Record<string, string[]> = {
  "api.example": ["93.184.216.34"],
  "rebind.example": ["127.0.0.1"],
};
const POLICY = { resolve: (host: string) => Promise.resolve(DNS[host] ?? []) };

/** Replaces fetch while `run` runs. */
async function withFetch<T>(
  answer: (signal?: AbortSignal) => Response | Promise<Response>,
  run: () => Promise<T>,
): Promise<T> {
  const real = globalThis.fetch;
  globalThis.fetch =
    ((_input: unknown, init: RequestInit = {}) =>
      Promise.resolve(answer(init.signal ?? undefined))) as typeof fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = real;
  }
}

/** The CloudHttpError `run` throws, checked to carry `code`. */
async function codeOf(run: () => Promise<unknown>, code: CloudHttpErrorCode) {
  const e = await assertRejects(run, CloudHttpError);
  assertEquals(e.code, code, e.message);
  assert(e instanceof Error);
  return e;
}

/** A fetch failure as Deno reports it: `TypeError("fetch failed")` with the reason in `cause`. */
const fetchFailure = (reason: string) => {
  throw new TypeError("fetch failed", {
    cause: new Error(
      `error sending request for url (https://api.example/?token=s3cret): ${reason}`,
    ),
  });
};

Deno.test("httpRequest codes: a response past maxResponseBytes throws too_large, declared or streamed", async () => {
  await withFetch(
    () => new Response("x".repeat(2048), { headers: { "content-length": "2048" } }),
    async () => {
      const e = await codeOf(
        () => cloudHttpRequest({ url: "https://api.example/", maxResponseBytes: 1024 }, POLICY),
        "too_large",
      );
      assert(e.message.includes("larger than 1024"), e.message);
      assert(!e.message.includes("egress policy"), "too large is not an egress refusal");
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
    () =>
      codeOf(
        () => cloudHttpRequest({ url: "https://api.example/", maxResponseBytes: 10_000 }, POLICY),
        "too_large",
      ),
  );
  // Exactly at the limit is fine: nothing is cut.
  await withFetch(() => new Response("y".repeat(1024)), async () => {
    const res = await cloudHttpRequest(
      { url: "https://api.example/", maxResponseBytes: 1024 },
      POLICY,
    );
    assertEquals(res.bytes.byteLength, 1024);
  });
});

Deno.test("httpRequest codes: policy refusals are blocked, an unresolvable name is dns", async () => {
  await codeOf(() => cloudHttpRequest({ url: "https://rebind.example/" }, POLICY), "blocked");
  await codeOf(() => cloudHttpRequest({ url: "http://api.example/" }, POLICY), "blocked");
  const dns = await codeOf(
    () => cloudHttpRequest({ url: "https://nowhere.example/" }, POLICY),
    "dns",
  );
  assert(dns.message.includes("egress policy"), "the message stays as it was");
});

Deno.test("httpRequest codes: invalid options are invalid_request", async () => {
  await codeOf(() => cloudHttpRequest({ url: "" }, POLICY), "invalid_request");
  await codeOf(() => cloudHttpRequest({ url: "nope" }, POLICY), "invalid_request");
  await codeOf(
    () => cloudHttpRequest({ url: "https://api.example/", timeoutMs: -1 }, POLICY),
    "invalid_request",
  );
});

Deno.test("httpRequest codes: timeout", async () => {
  await withFetch(
    (signal) =>
      new Promise<Response>((_res, rej) => {
        signal?.addEventListener("abort", () => rej(signal?.reason));
      }),
    async () => {
      const e = await codeOf(
        () => cloudHttpRequest({ url: "https://api.example/", timeoutMs: 50 }, POLICY),
        "timeout",
      );
      assert(e.message.includes("within 50 ms"));
    },
  );
});

Deno.test("httpRequest codes: connection refused, TLS, DNS at connect and other network failures", async () => {
  const cases: Array<[string, CloudHttpErrorCode]> = [
    [
      "client error (Connect): tcp connect error: Connection refused (os error 111)",
      "connection_refused",
    ],
    ["client error (Connect): invalid peer certificate: certificate expired", "tls"],
    ["client error (Connect): dns error: failed to lookup address information", "dns"],
    ["connection reset by peer", "network"],
  ];
  for (const [reason, code] of cases) {
    await withFetch(() => fetchFailure(reason), async () => {
      const e = await codeOf(
        () => cloudHttpRequest({ url: "https://api.example/?token=s3cret" }, POLICY),
        code,
      );
      assert(!e.message.includes("s3cret"), "the message never carries the URL");
      assert(e.message.includes("api.example"), "it names the host");
      assert(e.cause instanceof TypeError, "the original error is the cause");
    });
  }
  await withFetch(() => {
    throw new TypeError("Fetch failed: Requests to port 1 are blocked");
  }, () => codeOf(() => cloudHttpRequest({ url: "https://api.example:1/" }, POLICY), "blocked"));
});

Deno.test("httpRequest codes: the list is the documented, stable set", () => {
  assertEquals([...CLOUD_HTTP_ERROR_CODES], [
    "invalid_request",
    "blocked",
    "dns",
    "timeout",
    "connection_refused",
    "tls",
    "too_large",
    "network",
  ]);
});
