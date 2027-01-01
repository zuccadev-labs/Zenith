/**
 * Verifier de alto nivel: dado un archivo de plugin y su manifest firmado,
 * verifica TODA la cadena: estructura, firma, cadena de confianza, contenido.
 *
 * Es la función que llama el `mod.ts` antes de hacer `import(pluginUrl)`.
 *
 * Errores posibles: ver `VerificationFailure` en types.ts.
 */

import { createHash } from "node:crypto";
import { basename } from "@std/path";
import type { SignedPluginManifest, VerificationResult, VerifyOptions } from "./types.ts";
import { validateManifest } from "./manifest.ts";
import { findKey } from "./trust-store.ts";
import { verifyPluginSignature } from "./manifest.ts";
import { isHybrid, validHybridPublic } from "./hybrid.ts";
import { importPublicRaw } from "./keys.ts";

/** Resultado de validación de la firma cruda (sin trust check). */
async function checkRawSignature(
  manifest: SignedPluginManifest,
  publicKeyB64: string,
): Promise<boolean> {
  try {
    return await verifyPluginSignature({ manifest, publicKeyB64 });
  } catch (e) {
    // Loggear pero devolver false; el caller reporta
    console.warn(`[plugin-signing] signature check error: ${(e as Error).message}`);
    return false;
  }
}

/**
 * Verifies a plugin file against its signed manifest.
 *
 * Steps:
 *   1. Check the manifest's structure
 *   2. Check `manifestVersion`
 *   3. Check the basic fields (sha256 format, etc.)
 *   4. Find the key in the trust store
 *   5. Refuse a revoked key unless `allowRevoked`
 *   6. Verify the signature with the key's algorithm
 *   7. Hash the plugin file again and compare with `manifest.plugin.sha256`
 *   8. Measure its size again and compare
 *   9. Check the declared plugin name matches the file
 */
export async function verifyPlugin(
  opts: VerifyOptions,
): Promise<VerificationResult> {
  const { pluginPath, manifest: rawManifest, trust, allowRevoked = false } = opts;

  // 1. Validar estructura
  let manifest: SignedPluginManifest;
  try {
    manifest = validateManifest(rawManifest);
  } catch (e) {
    return {
      ok: false,
      reason: "manifest_malformed",
      detail: (e as Error).message,
    };
  }

  // 2. manifestVersion ya validado por validateManifest
  // 3. Campos básicos ya validados

  // Verificar nombre del plugin declarado vs archivo
  const pathBasename = basename(pluginPath);
  if (pathBasename !== manifest.plugin.name) {
    return {
      ok: false,
      reason: "plugin_name_mismatch",
      detail: `file=${pathBasename} manifest=${manifest.plugin.name}`,
    };
  }

  // 4. Buscar key
  const trustedKey = findKey(trust, manifest.plugin.author.keyId);
  if (!trustedKey) {
    return {
      ok: false,
      reason: "key_not_trusted",
      detail: `keyId=${manifest.plugin.author.keyId} author=${manifest.plugin.author.id}`,
    };
  }

  // 5. Check revoked
  if (trustedKey.revokedAt && !allowRevoked) {
    return {
      ok: false,
      reason: "key_revoked",
      detail:
        `keyId=${trustedKey.keyId} revokedAt=${trustedKey.revokedAt} reason=${trustedKey.revokedReason}`,
    };
  }

  // 6. Verificar firma cruda
  const sigValid = await checkRawSignature(manifest, trustedKey.publicKey);
  if (!sigValid) {
    return {
      ok: false,
      reason: "signature_invalid",
      detail: `keyId=${trustedKey.keyId}`,
    };
  }

  // 7-8. Re-hashear y re-medir el archivo del plugin
  let fileContent: Uint8Array;
  try {
    fileContent = await Deno.readFile(pluginPath);
  } catch (e) {
    return {
      ok: false,
      reason: "manifest_malformed", // Re-usar: indica que no se pudo validar
      detail: `Cannot read plugin file: ${(e as Error).message}`,
    };
  }
  const actualSha = createHash("sha256").update(fileContent).digest("hex");
  if (actualSha !== manifest.plugin.sha256) {
    return {
      ok: false,
      reason: "plugin_sha256_mismatch",
      detail: `expected=${manifest.plugin.sha256} actual=${actualSha}`,
    };
  }
  if (fileContent.byteLength !== manifest.plugin.size) {
    return {
      ok: false,
      reason: "plugin_size_mismatch",
      detail: `expected=${manifest.plugin.size} actual=${fileContent.byteLength}`,
    };
  }

  return {
    ok: true,
    keyId: trustedKey.keyId,
    author: manifest.plugin.author.id,
  };
}

/**
 * Whether a public key is a valid Ed25519 or hybrid key.
 * Useful before adding it to the trust store.
 */
export async function validatePublicKey(publicKeyB64: string): Promise<boolean> {
  if (isHybrid(publicKeyB64)) return validHybridPublic(publicKeyB64);
  try {
    await importPublicRaw(publicKeyB64);
    return true;
  } catch {
    return false;
  }
}
