/**
 * Wallet signatures for a project's own backend: Sign-In with Ethereum (EIP-4361) with single-use nonces, signature
 * checks (EIP-191, EIP-712) and native balances. Every route is master-only.
 *
 * `/web3/siwe` proves that someone controls an address and finds or creates its `_User`. It does not open a session:
 * sessions are engine-auth's, which has no wallet sign-in. It sends no transactions, mints nothing and reads no
 * contract events.
 */
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import { randomHex } from "../../core/crypto.ts";
import { errRes, jsonObject, jsonRes } from "../../core/trait-utils.ts";

/** The `web3` section of `zen.config.ts`. */
export interface Web3Config {
  /**
   * The domains a sign-in message may name, as the wallet shows them (`app.example.com`, with its port if it is not
   * the default). Without them `/web3/siwe` refuses every message.
   */
  readonly domains?: readonly string[];
  /** The chains a sign-in message may name (EIP-155 ids). Default: 1, Ethereum mainnet. */
  readonly chainIds?: readonly number[];
}

const NONCES = "_Web3Nonce";
/** Life of a sign-in nonce, and so of a signed message. */
export const SIWE_NONCE_TTL_MS = 10 * 60_000;

const invalid = (why: string) => ZenithErrors.validationFailed(why);
/** One answer for every message that does not hold: it does not say which check failed. */
const refused = () => ZenithErrors.unauthorized("The sign-in message is not valid.");

const text = (name: string, v: unknown, max: number): string => {
  if (typeof v !== "string" || !v || v.length > max) {
    throw invalid(`${name}: a string of 1 to ${max} characters.`);
  }
  return v;
};

/** The struct a typed-data signature is about: the only one no other struct refers to. */
function rootType(types: Record<string, { type: string }[]>): string | null {
  const names = Object.keys(types ?? {}).filter((n) => n !== "EIP712Domain");
  const used = new Set(
    names.flatMap((n) =>
      types[n].map((f) => f.type.replace(/(\[\d*\])+$/, "")).filter((t) => t !== n)
    ),
  );
  const roots = names.filter((n) => !used.has(n));
  return roots.length === 1 ? roots[0] : null;
}

/**
 * @barrits-trait ZenithWeb3
 * @barrits-summary ZenithWeb3
 * @barrits-provides web3-routes, web3, web3Bridge
 * @barrits-consumes db
 * @barrits-state web3Providers
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const Web3Trait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithWeb3",
  provides: ["web3-routes", "web3", "web3Bridge"],
  consumes: ["db"],
  state: ["web3Providers"],
  runtimes: ["deno"],
  summary:
    "Wallet signatures: Sign-In with Ethereum (EIP-4361) with single-use nonces, EIP-191 and EIP-712 checks, native balances.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    let domains: readonly string[] = [];
    let chainIds: readonly number[] = [1];

    const traitApi: any = {
      providers: new Map<string, { rpc: string; chainId: number }>(),

      /** Reads the `web3` configuration (createZenithApp, at boot); throws if it is invalid. */
      configure: (config: Web3Config = {}) => {
        for (const d of config.domains ?? []) {
          if (typeof d !== "string" || !URL.canParse(`https://${d}`) || /[/?#@\s]/.test(d)) {
            throw new Error(`web3.domains: ${JSON.stringify(d)} is not a domain.`);
          }
        }
        for (const c of config.chainIds ?? []) {
          if (!Number.isSafeInteger(c) || c < 1) {
            throw new Error(`web3.chainIds: ${JSON.stringify(c)} is not a chain id.`);
          }
        }
        domains = [...(config.domains ?? [])];
        chainIds = config.chainIds?.length ? [...config.chainIds] : [1];
      },

      addProvider: (name: string, rpc: string, chainId: number) => {
        traitApi.providers.set(name, { rpc, chainId });
      },

      /** Whether `signature` is `expectedAddress`'s over `message`. It says nothing about when or for whom. */
      verifyMessage: async (
        message: string,
        signature: string,
        expectedAddress: string,
      ): Promise<boolean> => {
        const viem = await import("viem");
        try {
          return await viem.verifyMessage({
            message,
            signature: signature as `0x${string}`,
            address: expectedAddress as `0x${string}`,
          });
        } catch (_e) {
          return false;
        }
      },

      /**
       * Whether `signature` is `expectedAddress`'s over the EIP-712 `message`. `primaryType` is the struct signed;
       * without it, the only one of `types` that no other refers to (false if there is no such one).
       */
      verifyTypedData: async (
        domain: any,
        types: any,
        message: any,
        signature: string,
        expectedAddress: string,
        primaryType?: string,
      ): Promise<boolean> => {
        const viem = await import("viem");
        try {
          // Never EIP712Domain: that signs the domain alone, so any message would pass with the same signature.
          const signed = primaryType ?? rootType(types);
          if (!signed || signed === "EIP712Domain") return false;
          return await viem.verifyTypedData(
            {
              domain,
              types,
              message,
              primaryType: signed,
              signature: signature as `0x${string}`,
              address: expectedAddress as `0x${string}`,
            } as any,
          );
        } catch (_e) {
          return false;
        }
      },

      getBalance: async (address: string, chainName: string = "ethereum"): Promise<string> => {
        const viem = await import("viem");
        if (!viem.isAddress(address, { strict: false })) throw invalid("address: 0x and 40 hex.");
        const provider = traitApi.providers.get(chainName);
        if (!provider) throw invalid(`The chain ${chainName} is not configured (addProvider).`);
        const client = viem.createPublicClient({ transport: viem.http(provider.rpc) });
        return (await client.getBalance({ address })).toString();
      },

      /** A nonce for one sign-in message, with what the message has to say. */
      createNonce: async () => {
        if (!domains.length) throw invalid("Sign-in needs web3.domains in the configuration.");
        const now = Date.now();
        const old = await db.find(
          NONCES,
          { expiresAt: { $lt: new Date(now).toISOString() } },
          { limit: 100 },
        );
        for (const n of old) await db.delete(NONCES, { objectId: n.objectId });
        const nonce = randomHex(16); // EIP-4361: at least 8 letters and digits
        const expiresAt = new Date(now + SIWE_NONCE_TTL_MS).toISOString();
        await db.create(NONCES, { nonce, expiresAt, used: false, ACL: {} });
        return { nonce, expiresAt, domains, chainIds };
      },

      /**
       * Checks an EIP-4361 message: its signature, a domain and chain of the configuration, its own dates, and a nonce
       * this server issued, which works once. Then finds or creates the user of that address.
       */
      signInWithEthereum: async (message: string, signature: string, address?: string) => {
        if (!domains.length) throw invalid("Sign-in needs web3.domains in the configuration.");
        const [{ getAddress }, siwe] = await Promise.all([import("viem"), import("viem/siwe")]);
        const fields = siwe.parseSiweMessage(message);
        const { address: signer, nonce, domain, chainId, uri, version, issuedAt } = fields;
        if (
          !signer || !nonce || !domain || !uri || !version || !issuedAt ||
          !domains.includes(domain) || !chainIds.includes(chainId ?? 0) ||
          !siwe.validateSiweMessage({
            message: fields,
            ...(address !== undefined ? { address: address as `0x${string}` } : {}),
          }) || !(await traitApi.verifyMessage(message, signature, signer))
        ) throw refused();
        const issued = await db.findOne(NONCES, { nonce });
        if (!issued || Date.parse(issued.expiresAt) <= Date.now()) throw refused();
        // In one database step, so that of two requests with the same message only one gets through.
        const won = await db.updateIf(NONCES, issued.objectId, { used: false }, { used: true });
        if (!won) throw refused();

        // One wallet, one user, however the address is written; earlier versions stored it as it came.
        const id = getAddress(signer);
        let user = await db.findOne("_User", {
          "authData.ethereum.id": { $in: [id, id.toLowerCase(), signer, address ?? id] },
        });
        user ??= await db.create("_User", {
          username: `eth_${id.toLowerCase()}`,
          authData: { ethereum: { id } },
          emailVerified: false,
        });
        return { userId: user.objectId, address: id, authenticated: true };
      },
    };

    const answer = async (work: () => Promise<unknown>) => {
      try {
        return jsonRes(await work());
      } catch (e) {
        return errRes(e);
      }
    };

    const web3_routes = [
      {
        method: "POST" as const,
        path: "/web3/siwe/nonce",
        _openapi: {
          summary: "Crea el nonce de un inicio de sesión con Ethereum",
          description:
            "Vale una vez, durante 10 minutos. Va en el mensaje EIP-4361 que firma la wallet, con uno de los dominios y cadenas que devuelve.",
        },
        handler: () => answer(() => traitApi.createNonce()),
      },
      {
        method: "POST" as const,
        path: "/web3/siwe",
        _openapi: {
          summary: "Comprueba un inicio de sesión con Ethereum (EIP-4361)",
          description:
            "Cuerpo {message, signature, address?}. Exige un nonce de /web3/siwe/nonce sin usar y un dominio y una cadena de la configuración; si no, 401. Devuelve el usuario de la dirección; no abre una sesión.",
        },
        handler: (req: Request) =>
          answer(async () => {
            const b = await jsonObject(req);
            return await traitApi.signInWithEthereum(
              text("message", b.message, 8192),
              text("signature", b.signature, 1024),
              b.address === undefined ? undefined : text("address", b.address, 42),
            );
          }),
      },
      {
        method: "POST" as const,
        path: "/web3/verify",
        _openapi: {
          summary: "Verifica un mensaje firmado",
          description:
            "Solo dice si la firma es de esa dirección. Una firma se puede repetir: para iniciar sesión, usa /web3/siwe.",
        },
        handler: (req: Request) =>
          answer(async () => {
            const b = await jsonObject(req);
            return {
              valid: await traitApi.verifyMessage(
                text("message", b.message, 65_536),
                text("signature", b.signature, 1024),
                text("address", b.address, 42),
              ),
            };
          }),
      },
      {
        method: "GET" as const,
        path: "/web3/balance/:address",
        _openapi: {
          summary: "Lee el saldo del token nativo",
          parameters: [{ name: "address", in: "path", required: true, schema: { type: "string" } }],
        },
        handler: (_req: Request, ctx: any) =>
          answer(async () => {
            const address = String(ctx.params.address);
            return { address, balance: await traitApi.getBalance(address) };
          }),
      },
    ];

    return {
      "web3-routes": web3_routes,
      "web3": traitApi,
      "web3Bridge": traitApi,
    };
  },
});
