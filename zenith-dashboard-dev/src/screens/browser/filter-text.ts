import { type Constraint, type Filter, isRelative, type KeyOperand, type NearOperand, operandOf } from "@core/parse/filters";
import type { Field } from "@core/parse/types";
import type { TextKey, texts } from "../../i18n";

type T = ReturnType<typeof texts.translate>;

export const constraintLabel = (constraint: Constraint, t: T): string => t(`filter_${constraint}` as TextKey);

/** A filter in words: `price is greater than 20`. */
export function describeFilter(f: Filter, field: Field | undefined, t: T, locale: string): string {
  const label = constraintLabel(f.constraint, t);
  const v = f.compareTo;
  const name = f.class ? `${f.class}.${f.field}` : f.field;
  let value = "";
  switch (operandOf(f.constraint, field?.type ?? "String")) {
    case "none":
      break;
    case "date":
      if (isRelative(v)) {
        value = relativeText(v.value, locale);
        break;
      }
      value = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(String(v)));
      break;
    case "key":
      value = (v as KeyOperand).key;
      break;
    case "keyValue": {
      const { key, value: to } = v as KeyOperand;
      return `${name}.${key} ${label} ${to}`;
    }
    case "near": {
      const n = v as NearOperand;
      value = `${n.latitude}, ${n.longitude} (${n.kilometers} km)`;
      break;
    }
    default:
      value = Array.isArray(v) ? v.join(", ") : String(v);
  }
  return [name, label, value].filter(Boolean).join(" ");
}

const UNITS = [["day", 86400], ["hour", 3600], ["minute", 60], ["second", 1]] as const;
/** Seconds from now in words: `7 days ago`. */
export function relativeText(seconds: number, locale: string): string {
  const [unit, size] = UNITS.find(([, size]) => Math.abs(seconds) >= size && seconds % size === 0) ?? UNITS[3];
  return new Intl.RelativeTimeFormat(locale).format(seconds / size, unit);
}
