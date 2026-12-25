/**
 * The mTLS wiring of the gRPC piece (ADR-002), end to end on localhost: the catalog composes the `mtls`
 * capability with gRPC, the boot step loads ZENITH_TLS_* and ZENITH_PEER_SPKI_PINS (and refuses a missing or
 * broken configuration in production), and a real grpc-js server and client speak mTLS with SPKI pins:
 * a pinned peer gets through, an unpinned client is refused by the server, and an unpinned server is
 * refused by the client.
 *
 * Certificates come from the `openssl` CLI (a CA and two node certificates); without it these tests are
 * skipped.
 */
import { assert, assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import { Buffer } from "node:buffer";
import { computeSpkiPin } from "../../src/traits/cluster/mtls.ts";
import {
  loadMTlsMaterial,
  MTlsConfigError,
  type MTlsService,
  MTlsTrait,
  prepareMTls,
} from "../../src/traits/cluster/mtls.trait.ts";
import { gRPCTrait } from "../../src/traits/cluster/grpc.trait.ts";
import { FEATURE_CATALOG } from "../../src/traits/catalog.ts";
import { selectFeatures, traitsOf } from "../../src/core/feature-catalog.ts";

const HAS_OPENSSL = await new Deno.Command("openssl", { args: ["version"], stdout: "null" })
  .output().then((o) => o.success).catch(() => false);

const ENV = [
  "ZENITH_TLS_CA_PATH",
  "ZENITH_TLS_CERT_PATH",
  "ZENITH_TLS_KEY_PATH",
  "ZENITH_PEER_SPKI_PINS",
  "ZENITH_TLS_REQUIRE_CLIENT",
  "ZENITH_TLS_MIN_VERSION",
  "ZENITH_MODE",
];

async function openssl(args: string[]) {
  const out = await new Deno.Command("openssl", { args, stdout: "piped", stderr: "piped" })
    .output();
  if (!out.success) throw new Error(`openssl: ${new TextDecoder().decode(out.stderr)}`);
}

interface Pki {
  dir: string;
  ca: string;
  node: (name: string) => { cert: string; key: string; pin: () => Promise<string> };
}

/** A CA and leaf certificates for localhost/127.0.0.1 it signed (as cert-manager or Vault PKI would). */
async function makePki(leaves: string[]): Promise<Pki> {
  const dir = await Deno.makeTempDir({ prefix: "zenith_mtls_grpc_" });
  const ca = join(dir, "ca.pem");
  await openssl([
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    join(dir, "ca.key"),
    "-out",
    ca,
    "-days",
    "2",
    "-subj",
    "/CN=Zenith Test CA",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign,cRLSign",
  ]);
  const ext = join(dir, "leaf.ext");
  await Deno.writeTextFile(
    ext,
    "subjectAltName=DNS:localhost,IP:127.0.0.1\nbasicConstraints=CA:FALSE\n" +
      "extendedKeyUsage=serverAuth,clientAuth\n",
  );
  for (const name of leaves) {
    await openssl([
      "req",
      "-new",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      join(dir, `${name}.key`),
      "-out",
      join(dir, `${name}.csr`),
      "-subj",
      `/CN=${name}`,
    ]);
    await openssl([
      "x509",
      "-req",
      "-in",
      join(dir, `${name}.csr`),
      "-CA",
      ca,
      "-CAkey",
      join(dir, "ca.key"),
      "-CAcreateserial",
      "-out",
      join(dir, `${name}.pem`),
      "-days",
      "2",
      "-extfile",
      ext,
    ]);
  }
  return {
    dir,
    ca,
    node: (name) => ({
      cert: join(dir, `${name}.pem`),
      key: join(dir, `${name}.key`),
      pin: async () => computeSpkiPin(await Deno.readTextFile(join(dir, `${name}.pem`))),
    }),
  };
}

/** Runs `fn` with these variables set and every other ZENITH_TLS_* one unset. */
async function withEnv<T>(vars: Record<string, string>, fn: () => Promise<T>): Promise<T> {
  const saved = Object.fromEntries(ENV.map((k) => [k, Deno.env.get(k)]));
  for (const k of ENV) Deno.env.delete(k);
  for (const [k, v] of Object.entries(vars)) Deno.env.set(k, v);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) Deno.env.delete(k);
      else Deno.env.set(k, v);
    }
  }
}

const nodeEnv = (pki: Pki, name: string, pins: string[]) => ({
  ZENITH_TLS_CA_PATH: pki.ca,
  ZENITH_TLS_CERT_PATH: pki.node(name).cert,
  ZENITH_TLS_KEY_PATH: pki.node(name).key,
  ZENITH_PEER_SPKI_PINS: pins.join(","),
});

const newMtls = () => (MTlsTrait as any).create({ traits: {} }).mtls as MTlsService;
const newGrpc = (mtls: MTlsService) =>
  (gRPCTrait as any).create({ traits: { mtls, telemetry: { log: () => {} } } }).grpc;

/** A unary method with JSON (de)serializers, which is what `callService` speaks. */
const echoService = {
  definition: {
    Say: {
      path: "/zenith.test.Echo/Say",
      requestStream: false,
      responseStream: false,
      requestSerialize: (v: unknown) => Buffer.from(JSON.stringify(v)),
      requestDeserialize: (b: Buffer) => JSON.parse(b.toString("utf8")),
      responseSerialize: (v: unknown) => Buffer.from(JSON.stringify(v)),
      responseDeserialize: (b: Buffer) => JSON.parse(b.toString("utf8")),
    },
  },
  implementation: {
    Say: (call: { request: unknown }, cb: (e: null, r: unknown) => void) =>
      cb(null, { echo: call.request }),
  },
};

function freePort(): number {
  const l = Deno.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (l.addr as Deno.NetAddr).port;
  l.close();
  return port;
}

const quiet = () => {};

Deno.test("mTLS wiring: the gRPC piece composes the mtls capability with it", () => {
  const entry = FEATURE_CATALOG.find((e) => e.id === "grpc")!;
  const traits = traitsOf([entry], { appId: "a" } as never) as Array<{ name: string }>;
  assertEquals(traits.map((t) => t.name), ["ZenithMTls", "ZenithgRPC"]);
  const ids = selectFeatures(
    FEATURE_CATALOG,
    { appId: "a", topology: ["http", "grpc"] } as never,
    quiet,
  ).map((f) => f.id);
  assert(ids.includes("grpc"));
});

Deno.test("mTLS wiring: production refuses to boot without TLS material", async () => {
  const dir = await Deno.makeTempDir();
  try {
    await withEnv({
      ZENITH_TLS_CA_PATH: join(dir, "ca.pem"),
      ZENITH_TLS_CERT_PATH: join(dir, "node.pem"),
      ZENITH_TLS_KEY_PATH: join(dir, "node.key"),
    }, async () => {
      const err = await assertRejects(
        () => prepareMTls(newMtls(), { production: true, warn: quiet }),
        MTlsConfigError,
      );
      assertStringIncludes(err.message, "Required TLS file not found");
      assertStringIncludes(err.message, "gRPC needs mTLS in production");
    });
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("mTLS wiring: development without any configuration warns and stays insecure; gRPC outside development refuses", async () => {
  await withEnv({}, async () => {
    // The default /etc/zenith/tls paths do not exist on a test machine.
    const warnings: string[] = [];
    const mtls = newMtls();
    assertEquals(
      await prepareMTls(mtls, { production: false, warn: (m) => warnings.push(m) }),
      false,
    );
    assertEquals(mtls.isConfigured(), false);
    assertStringIncludes(warnings.join("\n"), "WITHOUT TLS");
    await assertRejects(
      () => newGrpc(mtls).startServer(freePort()),
      Error,
      "mTLS is not configured",
    );
  });
});

Deno.test({
  name: "mTLS wiring: a broken configuration is refused, in development too",
  ignore: !HAS_OPENSSL,
  fn: async () => {
    const pki = await makePki(["a", "b"]);
    try {
      // a's certificate with b's key.
      await withEnv(
        { ...nodeEnv(pki, "a", []), ZENITH_TLS_KEY_PATH: pki.node("b").key },
        async () => {
          await assertRejects(
            () => prepareMTls(newMtls(), { production: false, warn: quiet }),
            MTlsConfigError,
            "cannot be used together",
          );
        },
      );
      await withEnv(nodeEnv(pki, "a", ["sha256-not-a-pin"]), async () => {
        await assertRejects(() => loadMTlsMaterial(), MTlsConfigError, "ZENITH_PEER_SPKI_PINS");
      });
      await withEnv({ ...nodeEnv(pki, "a", []), ZENITH_TLS_MIN_VERSION: "TLSv1.1" }, async () => {
        await assertRejects(() => loadMTlsMaterial(), MTlsConfigError, "ZENITH_TLS_MIN_VERSION");
      });
      // Production also needs the peer pins.
      await withEnv(nodeEnv(pki, "a", []), async () => {
        await assertRejects(
          () => prepareMTls(newMtls(), { production: true, warn: quiet }),
          MTlsConfigError,
          "ZENITH_PEER_SPKI_PINS is empty",
        );
      });
    } finally {
      await Deno.remove(pki.dir, { recursive: true });
    }
  },
});

Deno.test({
  name: "mTLS wiring: gRPC over mTLS with SPKI pins, end to end on localhost",
  ignore: !HAS_OPENSSL,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const pki = await makePki(["server", "client", "rogue"]);
    const serverPin = await pki.node("server").pin();
    const clientPin = await pki.node("client").pin();
    const port = freePort();
    const server = await withEnv(nodeEnv(pki, "server", [clientPin]), async () => {
      const mtls = newMtls();
      assertEquals(await prepareMTls(mtls, { production: true, warn: quiet }), true);
      const grpc = newGrpc(mtls);
      assertEquals(await grpc.startServer(port, { echo: echoService }), { port, secure: true });
      return grpc;
    });
    const clientWith = async (name: string, pins: string[]) =>
      await withEnv(nodeEnv(pki, name, pins), async () => {
        const mtls = newMtls();
        await prepareMTls(mtls, { production: true, warn: quiet });
        return newGrpc(mtls);
      });
    const call = (grpc: any) =>
      grpc.callService(`localhost:${port}`, "zenith.test.Echo", "Say", { hello: "mtls" });
    try {
      // Both sides pinned: the call goes through.
      const ok = await clientWith("client", [serverPin]);
      assertEquals(await call(ok), { echo: { hello: "mtls" } });

      // A client the CA signed but whose SPKI the server has not pinned.
      const rogue = await clientWith("rogue", [serverPin]);
      const refused = await assertRejects(() => call(rogue));
      assertStringIncludes(String((refused as Error).message), "not pinned");

      // A client that pins a different server SPKI refuses the server during the handshake.
      const wrongPin = await clientWith("client", [clientPin]);
      await assertRejects(() => call(wrongPin));

      // The engine's own service, as createZenithApp starts it, with the headers of the call.
      const seen: string[] = [];
      const served = await withEnv(nodeEnv(pki, "server", [clientPin]), () =>
        server.listen({
          port: 0,
          hostname: "127.0.0.1",
          appId: "app",
          handler: (req: Request) => {
            seen.push(`${req.method} ${new URL(req.url).pathname} ${req.headers.get("x-test")}`);
            return Response.json({ ok: 1 });
          },
        }));
      assertEquals(served.secure, true);
      const federation = (grpc: any) =>
        grpc.callService(`localhost:${served.port}`, "zenith.ZenithFederation", "Call", {
          targetAppId: "app",
          action: "GET /config",
        }, { "x-test": "yes" });
      const answer = await federation(ok);
      assertEquals([answer.success, answer.dataJson, answer.httpStatus], [true, '{"ok":1}', 200]);
      await assertRejects(() => federation(rogue));
      assertEquals(seen, ["GET /config yes"]);
    } finally {
      await server.closeConnections();
      await server.stopServer();
      await Deno.remove(pki.dir, { recursive: true });
    }
  },
});
