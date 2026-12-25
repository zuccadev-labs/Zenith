import { NumberInput } from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";

/** How many decimals each kind of figure takes. */
export const DECIMALS = { whole: 0, percent: 2, money: 2, price: 4, units: 3 } as const;

/**
 * A figure written by hand. NumberInput rounds what is typed to its step, which is one if nothing is said: 200.50 would
 * be kept as 201.
 */
export function Figure({ kind, value, onChange, name, max, invalid }: {
  kind: keyof typeof DECIMALS;
  value: number | null;
  onChange: (value: number | null) => void;
  name?: string;
  max?: number;
  invalid?: boolean;
}) {
  const { locale } = useFormat();
  const decimals = DECIMALS[kind];
  return (
    <NumberInput
      name={name}
      value={value}
      min={0}
      max={max}
      step={10 ** -decimals}
      largeStep={1}
      locale={locale}
      controls="none"
      formatOptions={{ minimumFractionDigits: kind === "money" || kind === "price" ? 2 : 0, maximumFractionDigits: decimals }}
      onValueChange={onChange}
      invalid={invalid}
    />
  );
}
