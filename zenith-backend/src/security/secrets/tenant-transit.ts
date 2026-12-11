/**
 * @module @zenith/security/secrets/tenant-transit
 *
 * Transit bound to one customer (`Zen.Plugins.Vault.forTenant`): every operation on a derived key (created with
 * `derived: true`) carries the context `tenant:<tenantId>`, so Vault derives one key per customer from the same
 * named key. A ciphertext of one customer does not decrypt with another's context, and the code cannot forget the
 * context on one call.
 */
import type { VaultClient } from "./vault-client.ts";
import type { ZenVaultTenantTransit } from "../../core/types.ts";

const TENANT_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/** The derivation context of a customer. */
export function tenantContext(tenantId: string): string {
  return `tenant:${tenantId}`;
}

/** Transit operations on `keyName` with the context of `tenantId`. Throws without a valid customer. */
export function tenantTransit(
  client: () => VaultClient,
  keyName: string,
  tenantId: string | undefined,
): ZenVaultTenantTransit {
  if (typeof tenantId !== "string" || !TENANT_ID.test(tenantId)) {
    throw new Error(
      "[Plugin:Vault] forTenant: no customer (pass tenantId or call it in a request of one).",
    );
  }
  const context = tenantContext(tenantId);
  return {
    tenantId,
    encrypt: (plaintext) => client().transitEncrypt(keyName, plaintext, { context }),
    decrypt: (ciphertext) => client().transitDecrypt(keyName, ciphertext, { context }),
    decryptBytes: (ciphertext) => client().transitDecryptBytes(keyName, ciphertext, { context }),
    rewrap: (ciphertext) => client().transitRewrap(keyName, ciphertext, { context }),
    dataKey: (opts = {}) => client().transitDataKey(keyName, { ...opts, context }),
  };
}
