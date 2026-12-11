/**
 * @module @zenith/security/secrets/tenant-transit
 *
 * Transit bound to one customer (`Zen.Plugins.Vault.forTenant`): every operation on a derived key (created with
 * `derived: true`) carries the context `tenant:<tenantId>`, so Vault derives one key per customer from the same
 * named key and a ciphertext of one customer does not decrypt with another's context.
 *
 * - **Only derived keys.** On a key without derivation Vault ignores nothing and isolates nothing: every customer
 *   would share one key. The first operation reads the key's metadata and refuses a key that is not derived; the
 *   answer is cached per client and key for a minute, so a key replaced in Vault is seen again soon.
 * - **Only the request's customer.** Inside a request the customer is the request's: naming another one is a
 *   confused deputy's door (a function forwarding `params.org`), so it throws. A job or a schedule names the customer
 *   it works for. An inbound route's `tenantFrom`, the code that decides the customer, gets a grant in
 *   `ctx.tenantGrant` that lets it name one while it runs: nothing ambient, so nested calls, triggers and timers it
 *   starts do not inherit it, and the grant is closed when tenantFrom returns. Code outside any context (a script, a
 *   startup hook) names the customer with `{ system: true }`.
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

/** Leave to name a customer, handed to an inbound route's tenantFrom and closed when it returns. */
export interface TenantGrant {
  readonly kind: "tenant-grant";
}

const openGrants = new WeakSet<TenantGrant>();

/** A grant for one tenantFrom call; `close()` ends it (calls made with it afterwards throw). */
export function openTenantGrant(): { grant: TenantGrant; close(): void } {
  const grant: TenantGrant = Object.freeze({ kind: "tenant-grant" as const });
  openGrants.add(grant);
  return { grant, close: () => void openGrants.delete(grant) };
}

function assertGrantOpen(grant: TenantGrant): void {
  if (!openGrants.has(grant)) {
    throw new Error(
      "[Plugin:Vault] forTenant: the tenantFrom grant is closed (tenantFrom has returned).",
    );
  }
}

export interface ForTenantOptions {
  /** Code outside any request or job (a script, a startup hook) that names the customer. */
  system?: boolean;
  /** `ctx.tenantGrant` of an inbound route's tenantFrom: name the customer while tenantFrom runs. */
  grant?: TenantGrant;
}

/**
 * The customer `forTenant` works for. With an open tenantFrom grant, the one named; in a request, the request's
 * (naming another throws); in a job, the one named (or the job's); with no context, only one named with
 * `{ system: true }`.
 */
export function forTenantId(
  store: TenantScope | undefined,
  explicit?: string,
  opts: ForTenantOptions = {},
): string {
  let tenantId: string | undefined;
  if (opts.grant) {
    assertGrantOpen(opts.grant);
    tenantId = explicit;
  } else if (!store) {
    if (!opts.system) {
      throw new Error(
        "[Plugin:Vault] forTenant: outside a request or a job, name the customer with { system: true }.",
      );
    }
    tenantId = explicit;
  } else if (store.job) {
    tenantId = explicit ?? store.tenantId;
  } else {
    if (explicit !== undefined && explicit !== store.tenantId) {
      throw new Error(
        "[Plugin:Vault] forTenant: a request may only use its own customer's key (name a customer only in jobs).",
      );
    }
    tenantId = store.tenantId;
  }
  if (typeof tenantId !== "string" || !TENANT_ID.test(tenantId)) {
    throw new Error(
      "[Plugin:Vault] forTenant: no customer (call it in a request of one, or name it in a job).",
    );
  }
  return tenantId;
}

/** How long a key found derived is trusted before it is read again. */
export const DERIVED_CHECK_TTL_MS = 60_000;
/** Derived keys already checked, per client: key name → when the check expires. */
const derivedKeys = new WeakMap<VaultClient, Map<string, number>>();

async function ensureDerived(client: VaultClient, keyName: string): Promise<void> {
  let known = derivedKeys.get(client);
  if ((known?.get(keyName) ?? 0) > Date.now()) return;
  const info = await client.transitKeyInfo(keyName);
  if (info.derived !== true) {
    known?.delete(keyName);
    throw new Error(
      `[Plugin:Vault] forTenant: Transit key ${keyName} is not derived; every customer would share it. Create a key with derived: true.`,
    );
  }
  if (!known) derivedKeys.set(client, known = new Map());
  known.set(keyName, Date.now() + DERIVED_CHECK_TTL_MS);
}

/** Transit operations on the derived key `keyName` with the context of `tenantId`. */
export function tenantTransit(
  client: () => VaultClient,
  keyName: string,
  tenantId: string,
  grant?: TenantGrant,
): ZenVaultTenantTransit {
  if (typeof tenantId !== "string" || !TENANT_ID.test(tenantId)) {
    throw new Error("[Plugin:Vault] forTenant: not a customer id.");
  }
  const context = tenantContext(tenantId);
  const checked = async () => {
    // Taken under a tenantFrom grant: usable only while that tenantFrom runs.
    if (grant) assertGrantOpen(grant);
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
