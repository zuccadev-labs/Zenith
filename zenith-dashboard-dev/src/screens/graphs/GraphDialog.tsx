import { type ReactNode, useState } from "react";
import { Button, Checkbox, Field, IconButton, Input, Select } from "@zuccadev-labs/zuix/zui";
import { readFormula } from "@core/parse/formula";
import {
  AGGREGATIONS,
  type Aggregation,
  type Calculated,
  CHART_TYPES,
  type ChartType,
  type Graph,
  isDrawable,
  type Operator,
  OPERATORS,
  type Series,
} from "@core/parse/graph";
import type { Dialog, GraphColumn } from "../../state";
import { insight } from "../../i18n/insight";
import { tools } from "../../i18n/tools";
import { FormModal } from "../browser/dialogs/FormModal";
import { useOpen } from "../zenith/parts";

type T = ReturnType<typeof insight.useText>;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NO_AXIS: ReadonlySet<ChartType> = new Set(["pie", "doughnut"]);

/** What is wrong with a formula, or nothing. `known` are the names it can read. */
function formulaError(text: string, known: readonly string[], t: T): string | undefined {
  if (!text.trim()) return undefined;
  try {
    const unknown = readFormula(text).names.filter((n) => !known.includes(n) && !known.includes(n.split(".")[0]!));
    return unknown.length ? t("formulaUnknown", { names: unknown.join(", ") }) : undefined;
  } catch (e) {
    return t("formulaInvalid", { at: (e as Error).message });
  }
}

export default function GraphDialog({ dialog: { graph: from, columns, save, remove } }: { dialog: Extract<Dialog, { kind: "graph" }> }) {
  const t = insight.useText();
  const c = tools.useText();
  const open = useOpen();
  const named = (types?: GraphColumn["type"][]) => columns.filter((x) => !types || types.includes(x.type)).map((x) => ({ value: x.name, label: x.name }));
  const all = named();
  const numbers = named(["Number", "Object"]);
  const [graph, setGraph] = useState<Graph>(() =>
    from ?? {
      id: crypto.randomUUID(),
      chartType: "bar",
      title: "",
      xColumn: columns.find((x) => x.type === "String" && x.name !== "objectId")?.name ?? "createdAt",
      series: [{ title: "", fields: ["objectId"].filter((n) => columns.some((x) => x.name === n)), aggregationType: "count" }],
      calculatedValues: [],
      showLegend: true,
      showGrid: true,
      showAxisLabels: true,
      isStacked: false,
      maxDataPoints: 1000,
    }
  );
  const set = (change: Partial<Graph>) => setGraph((g) => ({ ...g, ...change }));
  const series = graph.series ?? [];
  const calculated = graph.calculatedValues ?? [];
  const known = [...columns.map((x) => x.name), ...series.map((s) => s.title ?? "").filter(Boolean)];
  const badName = (v: Calculated, i: number) => !NAME.test(v.name) || calculated.some((x, j) => j < i && x.name === v.name);
  const broken = calculated.some((v, i) =>
    badName(v, i) ||
    (v.operator === "formula"
      ? !v.formula?.trim() || !!formulaError(v.formula, [...known, ...calculated.slice(0, i).map((x) => x.name)], t)
      : !v.fields?.length)
  );
  const { chartType } = graph;
  const mixes = chartType === "bar" || chartType === "line";
  const changeSeries = (i: number, change: Partial<Series>) => set({ series: series.map((s, j) => (j === i ? { ...s, ...change } : s)) });
  const changeValue = (i: number, change: Partial<Calculated>) => set({ calculatedValues: calculated.map((s, j) => (j === i ? { ...s, ...change } : s)) });
  const lookOf = (item: Series | Calculated, change: (c: Partial<Series & Calculated>) => void) =>
    mixes
      ? (
        <>
          <Field label={t("drawAs")}>
            <Select
              value={item.chartType || "same"}
              onValueChange={(v) => change({ chartType: v === "same" ? undefined : v })}
              options={[{ value: "same", label: t("asChart") }, { value: "bar", label: t("type_bar") }, { value: "line", label: t("type_line") }]}
            />
          </Field>
          <Checkbox checked={!!item.useSecondaryYAxis} onCheckedChange={(on) => change({ useSecondaryYAxis: on === true })}>{t("secondAxis")}</Checkbox>
        </>
      )
      : null;
  return (
    <FormModal
      size="lg"
      title={t(from ? "editGraph" : "newGraph")}
      action={c("save")}
      disabled={broken || !isDrawable(graph)}
      onSubmit={() => {
        save({ ...graph, title: graph.title?.trim() });
        open(null);
      }}
      extra={remove
        ? <Button variant="ghost" icon="trash" onClick={() => (remove(), open(null))}>{t("deleteGraph")}</Button>
        : undefined}
    >
      <div className="dash-pair">
        <Field label={t("graphTitle")} optionalLabel={t("optional")}>
          <Input autoFocus value={graph.title ?? ""} onChange={(e) => set({ title: e.target.value })} />
        </Field>
        <Field label={t("chartType")}>
          <Select value={chartType} onValueChange={(v) => set({ chartType: v as ChartType })} options={CHART_TYPES.map((v) => ({ value: v, label: t(`type_${v}`) }))} />
        </Field>
      </div>
      {NO_AXIS.has(chartType) ? null : (
        <Field label={t("xAxis")}>
          <Select
            searchable
            value={graph.xColumn ?? ""}
            onValueChange={(xColumn) => set({ xColumn })}
            options={chartType === "scatter" ? numbers : all}
          />
        </Field>
      )}
      {chartType === "scatter"
        ? <Field label={t("yAxis")}><Select searchable value={graph.yColumn ?? ""} onValueChange={(yColumn) => set({ yColumn })} options={numbers} /></Field>
        : (
          <>
            <Field label={t("groupBy")} optionalLabel={t("optional")}>
              <Select multiple searchable value={graph.groupByColumn ?? []} onValueChange={(v) => set({ groupByColumn: v.length ? v : null })} options={all} />
            </Field>
            <Group title={t("series")} add={t("addSeries")} onAdd={() => set({ series: [...series, { title: "", fields: [], aggregationType: "sum" }] })}>
              {series.map((s, i) => (
                <Item key={i} name={s.title || t("seriesN", { n: i + 1 })} t={t} remove={() => set({ series: series.filter((_, j) => j !== i) })}>
                  <Field label={t("fields")} hint={t("fieldsHint")}>
                    <Select
                      multiple
                      searchable
                      value={s.fields}
                      onValueChange={(fields) => changeSeries(i, { fields })}
                      options={withPaths(s.aggregationType === "count" ? all : numbers, s.fields)}
                    />
                  </Field>
                  <Field label={t("aggregation")}>
                    <Select
                      value={s.aggregationType ?? "count"}
                      onValueChange={(v) => changeSeries(i, { aggregationType: v as Aggregation })}
                      options={AGGREGATIONS.map((v) => ({ value: v, label: t(`agg_${v}`) }))}
                    />
                  </Field>
                  <Field label={t("graphTitle")} optionalLabel={t("optional")}>
                    <Input value={s.title ?? ""} onChange={(e) => changeSeries(i, { title: e.target.value })} />
                  </Field>
                  {lookOf(s, (change) => changeSeries(i, change))}
                </Item>
              ))}
            </Group>
            <Group
              title={t("calculated")}
              add={t("addCalculated")}
              onAdd={() => set({ calculatedValues: [...calculated, { name: "", operator: "formula", fields: [], formula: "" }] })}
            >
              {calculated.map((v, i) => {
                const before = calculated.slice(0, i).map((x) => x.name).filter(Boolean);
                const hint = v.operator === "percent" ? t("percentHint") : v.operator === "ratio" ? t("ratioHint") : v.operator === "difference" ? t("differenceHint") : undefined;
                return (
                  <Item key={i} name={v.name || t("calculatedN", { n: i + 1 })} t={t} remove={() => set({ calculatedValues: calculated.filter((_, j) => j !== i) })}>
                    <Field label={t("valueName")} error={v.name && badName(v, i) ? t("nameInvalid") : undefined}>
                      <Input mono spellCheck={false} value={v.name} onChange={(e) => changeValue(i, { name: e.target.value })} />
                    </Field>
                    <Field label={t("operator")}>
                      <Select value={v.operator} onValueChange={(o) => changeValue(i, { operator: o as Operator })} options={OPERATORS.map((o) => ({ value: o, label: t(`op_${o}`) }))} />
                    </Field>
                    {v.operator === "formula"
                      ? (
                        <Field label={t("formula")} hint={t("formulaHint")} error={formulaError(v.formula ?? "", [...known, ...before], t)}>
                          <Input mono spellCheck={false} autoCapitalize="none" value={v.formula ?? ""} onChange={(e) => changeValue(i, { formula: e.target.value })} />
                        </Field>
                      )
                      : (
                        <Field label={t("fields")} hint={hint}>
                          <Select
                            multiple
                            searchable
                            maxSelected={v.operator === "percent" ? 2 : undefined}
                            value={v.fields ?? []}
                            onValueChange={(fields) => changeValue(i, { fields })}
                            options={[...withPaths(numbers, v.fields ?? []), ...before.map((n) => ({ value: n, label: n }))]}
                          />
                        </Field>
                      )}
                    {lookOf(v, (change) => changeValue(i, change))}
                  </Item>
                );
              })}
            </Group>
          </>
        )}
      {mixes
        ? (
          <div className="dash-pair">
            <Field label={t("axisTitle")} optionalLabel={t("optional")}><Input value={graph.yAxisTitlePrimary ?? ""} onChange={(e) => set({ yAxisTitlePrimary: e.target.value })} /></Field>
            <Field label={t("axisTitle2")} optionalLabel={t("optional")}><Input value={graph.yAxisTitleSecondary ?? ""} onChange={(e) => set({ yAxisTitleSecondary: e.target.value })} /></Field>
          </div>
        )
        : null}
      <div className="dash-row">
        <Checkbox checked={graph.showLegend !== false} onCheckedChange={(on) => set({ showLegend: on === true })}>{t("legend")}</Checkbox>
        {NO_AXIS.has(chartType) ? null : (
          <>
            <Checkbox checked={graph.showGrid !== false} onCheckedChange={(on) => set({ showGrid: on === true })}>{t("grid")}</Checkbox>
            <Checkbox checked={graph.showAxisLabels !== false} onCheckedChange={(on) => set({ showAxisLabels: on === true })}>{t("axisLabels")}</Checkbox>
          </>
        )}
        {chartType === "bar" ? <Checkbox checked={!!graph.isStacked} onCheckedChange={(on) => set({ isStacked: on === true })}>{t("stacked")}</Checkbox> : null}
      </div>
      <Field label={t("maxPoints")}>
        <Input
          type="number"
          min={1}
          max={10000}
          required
          value={graph.maxDataPoints ?? 1000}
          onChange={(e) => set({ maxDataPoints: Math.min(10_000, Math.max(1, Math.trunc(Number(e.target.value)) || 1)) })}
        />
      </Field>
    </FormModal>
  );
}

/** The fields chosen that are a path inside an Object, which the list of columns does not have. */
const withPaths = (options: { value: string; label: string }[], chosen: readonly string[]) => [
  ...options,
  ...chosen.filter((n) => !options.some((o) => o.value === n)).map((n) => ({ value: n, label: n })),
];

function Group({ title, add, onAdd, children }: { title: string; add: string; onAdd: () => void; children: ReactNode }) {
  return (
    <fieldset className="graph-group">
      <legend>{title}</legend>
      {children}
      <Button size="sm" icon="plus" onClick={onAdd}>{add}</Button>
    </fieldset>
  );
}

function Item({ name, t, remove, children }: { name: string; t: T; remove: () => void; children: ReactNode }) {
  return (
    <div className="graph-item" role="group" aria-label={name}>
      <div className="graph-item__head">
        <span className="dash-clip">{name}</span>
        <IconButton size="sm" icon="x-mark" label={t("removeItem", { name })} onClick={remove} />
      </div>
      {children}
    </div>
  );
}
