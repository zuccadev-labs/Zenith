import { useAtomValue, useSetAtom } from "jotai";
import { type FormEvent, useState } from "react";
import { Button, IconButton, Input, SegmentedControl, Select } from "@zuccadev-labs/zuix/zui";
import {
  type Constraint,
  constraintsFor,
  type Filter,
  isComplete,
  type KeyOperand,
  type NearOperand,
  operandOf,
} from "@core/parse/filters";
import type { Field } from "@core/parse/types";
import { texts } from "../../i18n";
import { appAtom, columnsAtom, filterEditorAtom, schemaAtom, viewAtom } from "../../state";
import { useSetView } from "../../ui/navigation";
import { constraintLabel } from "./filter-text";
import { localInput } from "./editors/dates";
import { PointerPicker } from "./editors/PointerPicker";

interface Draft extends Filter {
  id: number;
}
let nextId = 0;
const draft = (f: Filter): Draft => ({ ...f, id: nextId++ });

/** Writes the filters. Nothing is asked to Zenith until they are applied. */
export function FilterEditor() {
  const t = texts.useText();
  const { className, fields } = useAtomValue(schemaAtom)!;
  const columns = useAtomValue(columnsAtom);
  const view = useAtomValue(viewAtom);
  const close = useSetAtom(filterEditorAtom);
  const setView = useSetView();
  // The columns the team filters by most go first (`columnPreference[].filterSortToTop`).
  const top = new Set(useAtomValue(appAtom)?.columnPreference[className]?.filter((c) => c.filterSortToTop).map((c) => c.name));
  const names = columns.map((c) => c.name).filter((n) => constraintsFor(fields[n]!.type).length)
    .sort((a, b) => Number(top.has(b)) - Number(top.has(a)));
  const blank = (): Draft => {
    const field = names.find((n) => top.has(n)) ?? names.find((n) => fields[n]!.type === "String" && n !== "objectId") ?? names[0]!;
    return draft({ field, constraint: constraintsFor(fields[field]!.type)[0]! });
  };
  const [rows, setRows] = useState<Draft[]>(() => view.filters.length ? view.filters.map(draft) : [blank()]);
  const [match, setMatch] = useState(view.match);
  const change = (id: number, next: Partial<Filter>) =>
    setRows((list) => list.map((r) => (r.id === id ? { ...r, ...next } : r)));
  const unfinished = rows.some((r) => !fields[r.field] || !isComplete(r, fields[r.field]!.type));
  const apply = (e: FormEvent) => {
    e.preventDefault();
    if (unfinished) return;
    setView({ filters: rows.map(({ id: _id, ...f }) => f), match });
    close(false);
  };
  return (
    <form className="filters" onSubmit={apply} aria-label={t("filter")}>
      {rows.map((row) => {
        const field = fields[row.field];
        return (
          <div className="filters__row" key={row.id} role="group" aria-label={t("filterOn", { field: row.field })}>
            <Select
              aria-label={t("field")}
              searchable
              value={field ? row.field : ""}
              options={names.map((n) => ({ value: n, label: n }))}
              onValueChange={(name) => {
                const options = constraintsFor(fields[name]!.type);
                const constraint = options.includes(row.constraint) ? row.constraint : options[0]!;
                change(row.id, { field: name, constraint, compareTo: undefined });
              }}
            />
            {field
              ? (
                <>
                  <Select
                    aria-label={t("condition")}
                    value={row.constraint}
                    options={constraintsFor(field.type).map((c) => ({ value: c, label: constraintLabel(c, t) }))}
                    onValueChange={(c) => {
                      const constraint = c as Constraint;
                      const same = operandOf(constraint, field.type) === operandOf(row.constraint, field.type);
                      change(row.id, { constraint, ...(same ? {} : { compareTo: undefined }) });
                    }}
                  />
                  <Operand row={row} field={field} onChange={(compareTo) => change(row.id, { compareTo })} />
                </>
              )
              : null}
            <IconButton
              icon="x-mark"
              label={t("removeCondition")}
              onClick={() => setRows((list) => list.length > 1 ? list.filter((r) => r.id !== row.id) : [blank()])}
            />
          </div>
        );
      })}
      <div className="filters__foot">
        <Button size="sm" variant="ghost" icon="plus" onClick={() => setRows((list) => [...list, blank()])}>
          {t("addCondition")}
        </Button>
        {rows.length > 1
          ? (
            <SegmentedControl
              size="sm"
              label={t("match")}
              value={match}
              onValueChange={(v) => setMatch(v as "all" | "any")}
              items={[{ value: "all", label: t("matchAll") }, { value: "any", label: t("matchAny") }]}
            />
          )
          : null}
        <span className="grow" />
        <Button size="sm" variant="ghost" onClick={() => close(false)}>{t("cancel")}</Button>
        <Button size="sm" type="submit" variant="primary" disabled={unfinished}>{t("applyFilter")}</Button>
      </div>
    </form>
  );
}

const number = (text: string): number | undefined => (text.trim() === "" ? undefined : Number(text));

function Operand({ row, field, onChange }: { row: Filter; field: Field; onChange: (value: unknown) => void }) {
  const t = texts.useText();
  const v = row.compareTo;
  const label = t("value");
  switch (operandOf(row.constraint, field.type)) {
    case "none":
      return <span className="grow" />;
    case "number":
      return (
        <Input
          type="number"
          step="any"
          aria-label={label}
          value={typeof v === "number" ? v : ""}
          onChange={(e) => onChange(number(e.target.value))}
        />
      );
    case "boolean":
      return (
        <Select
          aria-label={label}
          placeholder={t("choose")}
          value={typeof v === "boolean" ? String(v) : ""}
          options={[{ value: "true", label: "true" }, { value: "false", label: "false" }]}
          onValueChange={(x) => onChange(x === "true")}
        />
      );
    case "date":
      return (
        <Input
          type="datetime-local"
          step={1}
          aria-label={label}
          value={typeof v === "string" ? localInput(v) : ""}
          onChange={(e) => onChange(e.target.value ? new Date(e.target.value).toISOString() : undefined)}
        />
      );
    case "id":
      return (
        <PointerPicker
          label={label}
          className={field.targetClass ?? ""}
          value={typeof v === "string" ? v : null}
          onChange={(id) => onChange(id ?? undefined)}
        />
      );
    case "key":
    case "keyValue": {
      const operand = (v ?? { key: "" }) as KeyOperand;
      return (
        <span className="filters__pair">
          <Input
            aria-label={t("key")}
            placeholder={t("keyExample")}
            mono
            spellCheck={false}
            value={operand.key}
            onChange={(e) => onChange({ ...operand, key: e.target.value })}
          />
          {operandOf(row.constraint, field.type) === "keyValue"
            ? (
              <Input
                aria-label={label}
                value={operand.value ?? ""}
                onChange={(e) => onChange({ ...operand, value: e.target.value })}
              />
            )
            : null}
        </span>
      );
    }
    case "near": {
      const near = (v ?? {}) as Partial<NearOperand>;
      const part = (name: keyof NearOperand, text: string, min?: number, max?: number) => (
        <Input
          type="number"
          step="any"
          min={min}
          max={max}
          aria-label={text}
          placeholder={text}
          value={near[name] ?? ""}
          onChange={(e) => onChange({ ...near, [name]: number(e.target.value) })}
        />
      );
      return (
        <span className="filters__pair">
          {part("latitude", t("latitude"), -90, 90)}
          {part("longitude", t("longitude"), -180, 180)}
          {part("kilometers", t("kilometers"), 0)}
        </span>
      );
    }
    default:
      return (
        <Input
          aria-label={label}
          placeholder={row.constraint === "containedIn" ? t("listExample") : undefined}
          mono={row.constraint === "matches"}
          maxLength={row.constraint === "matches" ? 256 : undefined}
          spellCheck={false}
          value={Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : ""}
          onChange={(e) => onChange(e.target.value)}
        />
      );
  }
}
