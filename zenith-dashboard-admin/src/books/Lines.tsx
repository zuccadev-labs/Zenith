/** What an order carries or an invoice charges, line by line, with what it adds up to. */
import { useId } from "react";
import { Button, Field, IconButton, Input, NumberInput } from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { RecordPicker } from "./Picker";
import { useMoney } from "./show";
import { bookTexts } from "./texts";
import { emptyLine, type FormLine, sumOf } from "./values";

export function LinesField({ kind, label, rows, purchase, currency, error, onChange }: {
  kind: "items" | "lines";
  label: string;
  rows: FormLine[];
  purchase: boolean;
  currency: string;
  error?: string;
  onChange: (rows: FormLine[]) => void;
}) {
  const t = bookTexts.useText();
  const f = useFormat();
  const money = useMoney();
  const problem = useId();
  const set = (key: number, change: Partial<FormLine>) => onChange(rows.map((r) => r.key === key ? { ...r, ...change } : r));
  const total = sumOf(rows);
  return (
    <fieldset className="lines" aria-describedby={error ? problem : undefined}>
      <legend>{label}</legend>
      {error ? <p id={problem} className="lines__error" role="alert">{error}</p> : null}
      {rows.map((row, i) => (
        <div key={row.key} className="lines__row" role="group" aria-label={t("line", { n: i + 1 })}>
          <Field label={t(kind === "items" ? "product" : "concept")} className="lines__what">
            {kind === "items"
              ? (
                <RecordPicker
                  to="products"
                  value={row.productId}
                  label={row.name}
                  onChange={(productId, product) =>
                    set(row.key, {
                      productId,
                      name: String(product?.name ?? ""),
                      price: product ? Number((purchase ? product.costPrice : product.salePrice) ?? 0) : row.price,
                    })}
                />
              )
              : <Input value={row.description} maxLength={500} onChange={(e) => set(row.key, { description: e.target.value })} />}
          </Field>
          <Field label={t("quantity")}>
            <NumberInput value={row.qty} min={0} locale={f.locale} controls="none" onValueChange={(qty) => set(row.key, { qty })} />
          </Field>
          <Field label={t("price")}>
            <NumberInput
              value={row.price}
              min={0}
              locale={f.locale}
              controls="none"
              formatOptions={{ minimumFractionDigits: 2, maximumFractionDigits: 4 }}
              onValueChange={(price) => set(row.key, { price })}
            />
          </Field>
          <Field label={t("taxPercent")}>
            <NumberInput value={row.tax} min={0} max={100} locale={f.locale} controls="none" onValueChange={(tax) => set(row.key, { tax })} />
          </Field>
          <IconButton
            icon="trash"
            variant="ghost"
            label={t("removeLine", { n: i + 1 })}
            disabled={rows.length === 1}
            onClick={() => onChange(rows.filter((r) => r.key !== row.key))}
          />
        </div>
      ))}
      <div className="lines__foot">
        <Button size="sm" variant="ghost" icon="plus" onClick={() => onChange([...rows, emptyLine()])}>{t("addLine")}</Button>
        <output className="figure">{t("f_total")}: <strong>{money(total.total, currency)}</strong></output>
      </div>
    </fieldset>
  );
}
