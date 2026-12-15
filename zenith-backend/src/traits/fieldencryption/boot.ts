/**
 * @module @zenith/traits/fieldencryption/boot
 *
 * What the boot (mod.ts) checks about sensitive fields once Cloud Code has loaded:
 * - a malformed `sensitive`/`searchable` option in a class defined in code stops it (schema.trait.ts);
 * - without the fieldEncryption piece, any sensitive field (in code or in `_SCHEMA`) stops it: its values would be
 *   stored in plaintext;
 * - with the piece, a field declared sensitive in code that still holds plaintext values starts its migration, so
 *   they stay readable, and the log says which `zen fields encrypt` finishes it.
 */
import type { LiveQueryEvent } from "../realtime/fanout.ts";
import { type CrudAdapter, type FieldCrypto, sensitiveDeclarations } from "./field-crypto.ts";
import type { FieldEncryptionConfig } from "./field-encryption.trait.ts";

/** The part of the piece the boot calls. */
export interface FieldEncryptionBoot {
  configure(o: { appId: string; production?: boolean; config?: FieldEncryptionConfig }): void;
  load(): Promise<void>;
  wrapAdapter<T extends CrudAdapter>(inner: T): T;
  sealEvent(e: LiveQueryEvent): Promise<LiveQueryEvent>;
  openEvent(e: LiveQueryEvent): Promise<LiveQueryEvent>;
  crypto(): FieldCrypto | null;
}

type Caps = Record<string, any>;

export async function fieldEncryptionBootChecks(engine: Caps): Promise<void> {
  const schema = engine["schema"];
  const fe = engine["field-encryption"] as FieldEncryptionBoot | undefined;
  const inCode: string[] = schema?.checkCodeSensitive?.() ?? [];
  if (!fe) {
    const stored = await engine["db"]?.find?.("_SCHEMA", {}, { limit: 10_000 }).catch(() => []) ??
      [];
    const found = sensitiveDeclarations(stored);
    if (found.length) {
      throw new Error(
        `[fieldEncryption] ${found.join(", ")} ${
          found.length === 1 ? "is" : "are"
        } sensitive in _SCHEMA: turn ` +
          `on the fieldEncryption piece (features.fieldEncryption) or the values would be stored in plaintext.`,
      );
    }
    return;
  }
  const fc = fe.crypto();
  if (!fc) return;
  for (const name of inCode) {
    const [className, field] = name.split(".");
    if (await fc.isMigrating(className, field)) continue;
    if (await fc.plaintextCount(className, field) > 0) {
      await fc.startMigration(className, field);
      console.warn(
        `[fieldEncryption] ${name} is sensitive in code but has values in plaintext: they stay readable until ` +
          `zen fields encrypt ${className} ${field} seals them.`,
      );
    }
  }
}
