/**
 * @module @zenith/security/secrets/tenant-transit
 *
 * Transit bound to one customer (`Zen.Plugins.Vault.forTenant`): every operation on a derived key (created with
 * `derived: true`) carries the context `tenant:<tenantId>`, so Vault derives one key per customer from the same
 * named key and a ciphertext of one customer does not decrypt with another's context.
 *
 * - **Only derived keys.** On a key without derivation Vault ignores nothing and isolates nothing: every customer
 *   would share one key. The first operation reads the key's metadata and refuses a key that is not derived; the
 *   answer is cached per client and key.
 * - **Only the request's customer.** Inside a request the customer is the request's: naming another one is a
 *   confused deputy's door (a function forwarding `params.org`), so it throws. A job or a schedule, outside any
 *   request, names the customer it works for.
 */
import type { VaultClient } from "./vault-client.ts";
import type { ZenVaultTenantTransit } from "../../core/types.ts";

const TENANT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/** The derivation context of a customer. */
export function tenantContext(tenantId: string): string {
  return `tenant:${tenantId}`;
}

/** What `forTenant` needs of the request it runs in (core/context.ts). */
export interface TenantScope {
  tenantId?: string;
  job?: unknown;
}

/**
 * The customer `forTenant` works for: the request's, or the one named outside a request. Throws when a request
 * names another customer, or when there is none.
 */
export function forTenantId(store: TenantScope | undefined, explicit?: string): string {
  const inRequest = !!store && !store.job;
  if (inRequest && explicit !== undefined && explicit !== store!.tenantId) {
    throw new Error(
      "[Plugin:Vault] forTenant: a request may only use its own customer's key (name a customer only in jobs).",
    );
  }
  const tenantId = inRequest ? store!.tenantId : explicit ?? store?.tenantId;
  if (typeof tenantId !== "string" || !TENANT_ID.test(tenantId)) {
    throw new Error(
      "[Plugin:Vault] forTenant: no customer (call it in a request of one, or name it in a job).",
    );
  }
  return tenantId;
}

/** Derived keys already checked, per client. */
const derivedKeys = new WeakMap<VaultClient, Set<string>>();

async function ensureDerived(client: VaultClient, keyName: string): Promise<void> {
  const known = derivedKeys.get(client);
  if (known?.has(keyName)) return;
  const info = await client.transitKeyInfo(keyName);
  if (info.derived !== true) {
    throw new Error(
      `[Plugin:Vault] forTenant: Transit key ${keyName} is not derived; every customer would share it. Create a key with derived: true.`,
    );
  }
  if (known) known.add(keyName);
  else derivedKeys.set(client, new Set([keyName]));
}

/** Transit operations on the derived key `keyName` with the context of `tenantId`. */
export function tenantTransit(
  client: () => VaultClient,
  keyName: string,
  tenantId: string,
): ZenVaultTenantTransit {
  if (typeof tenantId !== "string" || !TENANT_ID.test(tenantId)) {
    throw new Error("[Plugin:Vault] forTenant: not a customer id.");
  }
  const context = tenantContext(tenantId);
  const checked = async () => {
    const c = client();
    await ensureDerived(c, keyName);
    return c;
  };
  return {
    tenantId,
    encrypt: async (plaintext) => (await checked()).transitEncrypt(keyName, plaintext, { context }),
    decrypt: async (ciphertext) =>
      (await checked()).transitDecrypt(keyName, ciphertext, { context }),
    decryptBytes: async (ciphertext) =>
      (await checked()).transitDecryptBytes(keyName, ciphertext, { context }),
    rewrap: async (ciphertext) => (await checked()).transitRewrap(keyName, ciphertext, { context }),
    dataKey: async (opts = {}) => (await checked()).transitDataKey(keyName, { ...opts, context }),
  };
}
