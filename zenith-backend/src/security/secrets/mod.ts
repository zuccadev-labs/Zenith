/**
 * @module @zenith/security/secrets
 *
 * Public API para gestión de secrets.
 */

export {
  type KvV2Response,
  type PkiIssueResponse,
  type TransitKeyInfo,
  type TransitKeyType,
  type TransitOptions,
  VaultClient,
  type VaultConfig,
  type VaultLogger,
} from "./vault-client.ts";
export { forTenantId, tenantContext, tenantTransit } from "./tenant-transit.ts";
