import type { Schema } from "@core/parse/types";

const NAMES = ["name", "title", "username", "label", "email", "slug", "displayName", "code", "sku"];

/** The field that tells people which object it is: a well-known name, or the first text of the class. */
export function labelField(schema: Schema | undefined): string | undefined {
  if (!schema) return undefined;
  const texts = Object.keys(schema.fields).filter((n) => schema.fields[n]!.type === "String" && n !== "objectId");
  return NAMES.find((n) => texts.includes(n)) ?? texts[0];
}
