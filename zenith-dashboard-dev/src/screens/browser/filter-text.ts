import { type Constraint, type Filter, type KeyOperand, type NearOperand, operandOf } from "@core/parse/filters";
import type { Field } from "@core/parse/types";
import type { TextKey, texts } from "../../i18n";

type T = ReturnType<typeof texts.translate>;

export const constraintLabel = (constraint: Constraint, t: T): string => t(`filter_${constraint}` as TextKey);

/** A filter in words: `price is greater than 20`. */
export function describeFilter(f: Filter, field: Field | undefined, t: T, locale: string): string {
  const label = constraintLabel(f.constraint, t);
  const v = f.compareTo;
  let value = "";
  switch (operandOf(f.constraint, field?.type ?? "String")) {
    case "none":
      break;
    case "date":
      value = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(String(v)));
      break;
    case "key":
      value = (v as KeyOperand).key;
      break;
    case "keyValue": {
      const { key, value: to } = v as KeyOperand;
      return `${f.field}.${key} ${label} ${to}`;
    }
    case "near": {
      const n = v as NearOperand;
      value = `${n.latitude}, ${n.longitude} (${n.kilometers} km)`;
      break;
    }
    default:
      value = Array.isArray(v) ? v.join(", ") : String(v);
  }
  return [f.field, label, value].filter(Boolean).join(" ");
}
