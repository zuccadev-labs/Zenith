/**
 * @module @zenith/cluster/mtls.trait
 *
 * The `mtls` capability the gRPC piece uses (ADR-002): the node's certificate, its key, the CA and the
 * peer SPKI pins, loaded from `ZENITH_TLS_*` and `ZENITH_PEER_SPKI_PINS` (see mtls.ts), and the gRPC
 * credentials built from them.
 *
 * - **Boot** (`prepareMTls`, called by `createZenithApp`): in production the material must load and be
 *   valid, pins included, or the boot stops. In development a missing configuration leaves gRPC on its
 *   insecure development fallback, with a warning; a configuration that was given but is broken still
 *   stops the boot.
 * - **Server:** TLS with the node's certificate, client certificates required and checked against the
 *   CA during the handshake, the minimum TLS version applied, and the client's SPKI checked against the
 *   pins before any handler runs (an interceptor: grpc-js has no handshake-time hook on the server).
 * - **Client:** the same certificate as client identity, the CA as the only trust root, and the
 *   server's SPKI checked against the pins during the handshake (`checkServerIdentity`).
 */
import { asRequest } from "../../core/context.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { Buffer } from "node:buffer";
import { checkServerIdentity, createSecureContext, type PeerCertificate } from "node:tls";
import { createPrivateKey, createPublicKey } from "node:crypto";
import {
  computeSpkiPin,
  computeSpkiPinSync,
  loadMTlsConfig,
  type MTlsConfig,
  verifyPeerSpkiPinSync,
} from "./mtls.ts";

/** What a node needs to speak mTLS: the configuration and the PEM files it names. */
export interface MTlsMaterial {
  readonly config: MTlsConfig;
  readonly ca: Uint8Array;
  readonly cert: Uint8Array;
  readonly key: Uint8Array;
}

/** A configuration problem that must stop the boot. */
export class MTlsConfigError extends Error {
  override name = "MTlsConfigError";
}

const PIN = /^sha256-[A-Za-z0-9+/]{43}=$/;
const TLS_ENV = [
  "ZENITH_TLS_CA_PATH",
  "ZENITH_TLS_CERT_PATH",
  "ZENITH_TLS_KEY_PATH",
  "ZENITH_PEER_SPKI_PINS",
  "ZENITH_TLS_REQUIRE_CLIENT",
  "ZENITH_TLS_MIN_VERSION",
] as const;

/**
 * Loads and checks the mTLS material: the three files exist and parse, the key matches the certificate,
 * the pins are `sha256-<base64>`, and the minimum TLS version is 1.2 or 1.3. With `requirePins`, an empty
 * pin list is refused (production). Throws {@link MTlsConfigError} with what to fix.
 */
export async function loadMTlsMaterial(
  options: { requirePins?: boolean } = {},
): Promise<MTlsMaterial> {
  let config: MTlsConfig;
  try {
    config = await loadMTlsConfig();
  } catch (e) {
    throw new MTlsConfigError((e as Error).message);
  }
  const min = config.minTlsVersion ?? "TLSv1.3";
  if (min !== "TLSv1.2" && min !== "TLSv1.3") {
    throw new MTlsConfigError(
      `[mTLS] ZENITH_TLS_MIN_VERSION must be TLSv1.2 or TLSv1.3, not "${min}".`,
    );
  }
  const badPins = config.peerSpkiPins.filter((p) => !PIN.test(p));
  if (badPins.length) {
    throw new MTlsConfigError(
      `[mTLS] ZENITH_PEER_SPKI_PINS has values that are not sha256-<base64 of 32 bytes>: ${
        badPins.join(", ")
      }.`,
    );
  }
  if (options.requirePins && config.peerSpkiPins.length === 0) {
    throw new MTlsConfigError(
      "[mTLS] ZENITH_PEER_SPKI_PINS is empty: production requires the SPKI pins of the peer nodes " +
        "(ADR-002). `zen mtls-gen-dev` prints the pin of a certificate.",
    );
  }
  const [ca, cert, key] = await Promise.all(
    [config.caCertPath, config.certPath, config.keyPath].map((p) => Deno.readFile(p)),
  );
  const text = (b: Uint8Array) => new TextDecoder().decode(b);
  if (!text(ca).includes("-----BEGIN CERTIFICATE-----")) {
    throw new MTlsConfigError(`[mTLS] ${config.caCertPath} is not a PEM certificate.`);
  }
  if (!text(cert).includes("-----BEGIN CERTIFICATE-----")) {
    throw new MTlsConfigError(`[mTLS] ${config.certPath} is not a PEM certificate.`);
  }
  if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text(key))) {
    throw new MTlsConfigError(`[mTLS] ${config.keyPath} is not a PEM private key.`);
  }
  // The certificates must parse, and the key must belong to the node certificate. (Deno's
  // tls.createSecureContext does not check that pairing, so it is checked by comparing SPKIs.)
  try {
    await computeSpkiPin(text(ca));
    const certSpki = await computeSpkiPin(text(cert));
    const keySpki = createPublicKey(createPrivateKey(text(key))).export({
      type: "spki",
      format: "der",
    });
    if (computeSpkiPinSync(new Uint8Array(keySpki)) !== certSpki) {
      throw new Error(`the key in ${config.keyPath} does not belong to ${config.certPath}`);
    }
  } catch (e) {
    throw new MTlsConfigError(
      `[mTLS] the certificate, key or CA cannot be used together: ${(e as Error).message}`,
    );
  }
  return { config: { ...config, minTlsVersion: min }, ca, cert, key };
}

/** Whether the pins accept a peer certificate (an empty list accepts any certificate the CA signed). */
function peerPinned(peer: PeerCertificate | undefined, pins: readonly string[]): boolean {
  if (pins.length === 0) return true;
  const pub = peer?.pubkey;
  if (!pub || pub.length === 0) return false;
  return verifyPeerSpkiPinSync(new Uint8Array(pub), [...pins]).valid;
}

type GrpcModule = typeof import("@grpc/grpc-js");

/**
 * Server credentials: TLS with client certificates required (unless ZENITH_TLS_REQUIRE_CLIENT=false) and
 * verified against the CA, the configured minimum TLS version, and an interceptor that answers
 * UNAUTHENTICATED to a client whose SPKI is not pinned.
 */
export function mtlsServerCredentials(
  grpc: GrpcModule,
  material: MTlsMaterial,
): import("@grpc/grpc-js").ServerCredentials {
  const requireClient = material.config.requireClientCert !== false;
  const pins = material.config.peerSpkiPins;
  // ServerCredentials.createSsl() takes no minimum version, so the secure server options are given
  // directly (the members grpc-js reads when it binds; they are public in its typings).
  class MTlsServerCredentials extends grpc.ServerCredentials {
    constructor() {
      super({
        requestCert: requireClient,
        rejectUnauthorized: requireClient,
        minVersion: material.config.minTlsVersion,
      }, {
        ca: Buffer.from(material.ca),
        cert: Buffer.from(material.cert),
        key: Buffer.from(material.key),
      });
    }
    override _equals(other: import("@grpc/grpc-js").ServerCredentials): boolean {
      return other === this;
    }
  }
  const pinCheck: import("@grpc/grpc-js").ServerInterceptor = (_method, call) =>
    new grpc.ServerInterceptingCall(call, {
      start: (next) => {
        next({
          onReceiveMetadata: (metadata, mdNext) => {
            if (peerPinned(call.getAuthContext().sslPeerCertificate, pins)) {
              mdNext(metadata);
            } else {
              call.sendStatus({
                code: grpc.status.UNAUTHENTICATED,
                details: "The client certificate is not pinned (ZENITH_PEER_SPKI_PINS).",
              });
            }
          },
        });
      },
    });
  const creds = new MTlsServerCredentials();
  return requireClient && pins.length
    ? grpc.experimental.createServerCredentialsWithInterceptors(creds, [pinCheck])
    : creds;
}

/**
 * Client credentials: the node's certificate as its identity, the CA as the only trust root, the
 * minimum TLS version, and the server's SPKI checked against the pins during the handshake.
 */
export function mtlsClientCredentials(
  grpc: GrpcModule,
  material: MTlsMaterial,
): import("@grpc/grpc-js").ChannelCredentials {
  const pins = material.config.peerSpkiPins;
  const context = createSecureContext({
    ca: Buffer.from(material.ca),
    cert: Buffer.from(material.cert),
    key: Buffer.from(material.key),
    minVersion: material.config.minTlsVersion,
  });
  return grpc.credentials.createFromSecureContext(context, {
    checkServerIdentity: (hostname, cert) => {
      const hostError = checkServerIdentity(hostname, cert);
      if (hostError) return hostError;
      return peerPinned(cert, pins)
        ? undefined
        : new Error(`[mTLS] the server certificate of ${hostname} is not pinned.`);
    },
  });
}

/** The `mtls` capability. */
export interface MTlsService {
  /** Whether the material is loaded: the gRPC piece speaks mTLS only then. */
  isConfigured(): boolean;
  /** Loads the material (see {@link loadMTlsMaterial}); replaces what was loaded. */
  load(options?: { requirePins?: boolean }): Promise<MTlsMaterial>;
  /** The loaded configuration, or null. */
  config(): MTlsConfig | null;
  createServerCredentials(): Promise<import("@grpc/grpc-js").ServerCredentials>;
  createClientCredentials(address?: string): Promise<import("@grpc/grpc-js").ChannelCredentials>;
}

/**
 * The boot step: production requires valid material with pins, or throws. Development loads it when
 * any `ZENITH_TLS_*`/`ZENITH_PEER_SPKI_PINS` variable is set or the default files exist (a broken
 * configuration still throws); with nothing configured it returns false and warns that gRPC will
 * listen without TLS.
 */
export async function prepareMTls(
  mtls: MTlsService,
  options: { production: boolean; warn?: (m: string) => void },
): Promise<boolean> {
  const warn = options.warn ?? console.warn;
  if (options.production) {
    try {
      await mtls.load({ requirePins: true });
    } catch (e) {
      throw new MTlsConfigError(
        `${
          (e as Error).message
        } gRPC needs mTLS in production (ADR-002); set ZENITH_TLS_CA_PATH, ` +
          "ZENITH_TLS_CERT_PATH, ZENITH_TLS_KEY_PATH and ZENITH_PEER_SPKI_PINS, or leave grpc out of topology.",
      );
    }
    return true;
  }
  const configured = TLS_ENV.some((v) => Deno.env.get(v));
  try {
    await mtls.load();
    if (!mtls.config()?.peerSpkiPins.length) {
      warn("[mTLS] ZENITH_PEER_SPKI_PINS is empty: any certificate the CA signed is accepted.");
    }
    return true;
  } catch (e) {
    if (configured) throw e;
    warn(
      "[mTLS] No TLS material (ZENITH_TLS_* unset, no /etc/zenith/tls): with --mode=development gRPC " +
        "listens WITHOUT TLS; otherwise it refuses to start. Production refuses to boot like this.",
    );
    return false;
  }
}

/**
 * @barrits-trait ZenithMTls
 * @barrits-summary ZenithMTls
 * @barrits-provides mtls
 * @barrits-consumes
 * @barrits-state material
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const MTlsTrait = createTraitDescriptor({
  name: "ZenithMTls",
  provides: ["mtls"],
  consumes: [],
  state: ["material"],
  runtimes: ["deno"],
  summary:
    "mTLS material for the gRPC piece (ADR-002): CA, node certificate and key from ZENITH_TLS_*, peer SPKI pins from ZENITH_PEER_SPKI_PINS, and the gRPC server and client credentials built from them.",
  create: () => {
    let material: MTlsMaterial | null = null;
    const loaded = (): MTlsMaterial => {
      if (!material) {
        throw new MTlsConfigError(
          "[mTLS] not loaded: the boot loads it (prepareMTls) before gRPC can use it.",
        );
      }
      return material;
    };
    const api: MTlsService = {
      isConfigured: () => material !== null,
      load: async (options) => (material = await loadMTlsMaterial(options)),
      config: () => material?.config ?? null,
      createServerCredentials: async () =>
        mtlsServerCredentials(await asRequest(() => import("@grpc/grpc-js")), loaded()),
      createClientCredentials: async () =>
        mtlsClientCredentials(await asRequest(() => import("@grpc/grpc-js")), loaded()),
    };
    return { mtls: api };
  },
});
