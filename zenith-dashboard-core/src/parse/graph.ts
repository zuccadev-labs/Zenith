/**
 * Charts over rows, with the configuration and the arithmetic of Parse Dashboard's graphs: series of fields that are
 * added up per row and then aggregated, groups, and calculated values that may use the ones before them.
 */
import { type Formula, readFormula } from "./formula";
import { toText, typeOf } from "./values";

export const CHART_TYPES = ["bar", "line", "pie", "doughnut", "radar", "scatter"] as const;
export type ChartType = (typeof CHART_TYPES)[number];
export const AGGREGATIONS = ["count", "sum", "avg", "min", "max"] as const;
export type Aggregation = (typeof AGGREGATIONS)[number];
export const OPERATORS = ["sum", "percent", "average", "difference", "ratio", "formula"] as const;
export type Operator = (typeof OPERATORS)[number];

interface Look {
  /** In a bar or line chart, this one drawn in the other way. */
  chartType?: string;
  useSecondaryYAxis?: boolean;
  lineStyle?: string;
  barStyle?: string;
}
export interface Series extends Look {
  title?: string;
  fields: string[];
  aggregationType?: Aggregation;
}
export interface Calculated extends Look {
  name: string;
  operator: Operator;
  fields?: string[];
  formula?: string;
}
/** A graph as Parse Dashboard stores it. */
export interface Graph {
  id: string;
  title?: string;
  chartType: ChartType;
  xColumn?: string | null;
  yColumn?: string | null;
  series?: Series[] | null;
  groupByColumn?: string[] | null;
  calculatedValues?: Calculated[] | null;
  yAxisTitlePrimary?: string;
  yAxisTitleSecondary?: string;
  showLegend?: boolean;
  showGrid?: boolean;
  showAxisLabels?: boolean;
  isStacked?: boolean;
  maxDataPoints?: number;
}
export type Row = Record<string, unknown>;

const object = (v: unknown): Row => (v && typeof v === "object" ? v as Row : {});
const texts = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string" && x !== "");
const look = (o: Row): Look => ({
  ...(o.chartType === "bar" || o.chartType === "line" ? { chartType: o.chartType } : {}),
  ...(o.useSecondaryYAxis === true ? { useSecondaryYAxis: true } : {}),
  ...(typeof o.lineStyle === "string" && o.lineStyle ? { lineStyle: o.lineStyle } : {}),
  ...(typeof o.barStyle === "string" && o.barStyle ? { barStyle: o.barStyle } : {}),
});

/** A stored graph, or undefined when it is not one: it comes from storage or from another dashboard. */
export function readGraph(value: unknown): Graph | undefined {
  const g = object(value);
  if (typeof g.id !== "string" || !(CHART_TYPES as readonly unknown[]).includes(g.chartType)) return undefined;
  const groups = texts(g.groupByColumn);
  const list = (v: unknown) => (Array.isArray(v) ? v.map(object) : []);
  return {
    ...(g as unknown as Graph),
    groupByColumn: groups.length ? groups : null,
    series: list(g.series).map((s) => ({
      title: typeof s.title === "string" ? s.title : "",
      fields: texts(s.fields),
      aggregationType: (AGGREGATIONS as readonly unknown[]).includes(s.aggregationType) ? s.aggregationType as Aggregation : "count",
      ...look(s),
    })),
    calculatedValues: list(g.calculatedValues).flatMap((c): Calculated[] =>
      typeof c.name === "string" && (OPERATORS as readonly unknown[]).includes(c.operator)
        ? [{ name: c.name, operator: c.operator as Operator, fields: texts(c.fields), formula: typeof c.formula === "string" ? c.formula : "", ...look(c) }]
        : []
    ),
  };
}

/** `a.b` in an Object field, or the field itself. */
export const valueAt = (row: Row, path: string): unknown =>
  Object.hasOwn(row, path)
    ? row[path]
    : path.split(".").reduce<unknown>((v, key) => (v && typeof v === "object" && Object.hasOwn(v, key) ? (v as Row)[key] : undefined), row);

/** The number of a value: itself, or 1 for a pointer, which is only worth counting. */
function numberOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return typeOf(value) === "Pointer" ? 1 : null;
}

const total = (v: readonly number[]) => v.reduce((a, b) => a + b, 0);
export function aggregate(values: readonly number[], how: Aggregation = "count"): number {
  if (!values.length) return 0;
  switch (how) {
    case "sum":
      return total(values);
    case "avg":
      return total(values) / values.length;
    case "min":
      return values.reduce((a, b) => Math.min(a, b));
    case "max":
      return values.reduce((a, b) => Math.max(a, b));
    default:
      return values.length;
  }
}

const labelOf = (s: Series, i: number): string => s.title?.trim() || s.fields.join(" + ") || `Series ${i + 1}`;
const fieldsOf = (row: Row, fields: readonly string[]) => fields.map((f) => numberOf(valueAt(row, f))).filter((v) => v !== null);

type Compiled = Calculated & { compiled?: Formula };
/** The ones that can be worked out: with a name, and with fields or a formula that reads. */
function usable(calculated: readonly Calculated[] | null | undefined): Compiled[] {
  return (calculated ?? []).flatMap((c): Compiled[] => {
    if (!c.name) return [];
    if (c.operator !== "formula") return c.fields?.length ? [c] : [];
    try {
      return c.formula?.trim() ? [{ ...c, compiled: readFormula(c.formula) }] : [];
    } catch {
      return [];
    }
  });
}
function calculate(row: Row, c: Compiled): number | null {
  // A field with no value counts as zero, as in the sums.
  if (c.compiled) return c.compiled.value((name) => numberOf(valueAt(row, name)) ?? 0);
  const values = fieldsOf(row, c.fields!);
  if (!values.length) return null;
  const [first, ...rest] = values as [number, ...number[]];
  switch (c.operator) {
    case "sum":
      return total(values);
    case "average":
      return total(values) / values.length;
    case "difference":
      return rest.reduce((a, b) => a - b, first);
    case "ratio": {
      const by = rest.reduce((a, b) => a * b, 1);
      return rest.length && by ? first / by : null;
    }
    default:
      return rest.length && rest[0] ? (first / rest[0]) * 100 : null;
  }
}

/** One line of the chart: its values so far, by place on the axis. */
interface Line {
  name: string;
  look: Look;
  at: Map<string, number[]>;
  /** Of `percent` and `average`: the parts of each row, because a percentage of rows is not their sum. */
  parts: Map<string, [number, number]>;
  how: Aggregation | Operator;
  series: boolean;
}
function settle(line: Line, place: string): number {
  const values = line.at.get(place) ?? [];
  if (line.series) return aggregate(values, line.how as Aggregation);
  const [up, down] = line.parts.get(place) ?? [0, 0];
  if (line.how === "percent") return down ? (up / down) * 100 : 0;
  if (line.how === "average") return down ? up / down : 0;
  return aggregate(values, line.how === "ratio" || line.how === "formula" ? "avg" : "sum");
}

function collect(rows: readonly Row[], graph: Graph, placeOf: (row: Row) => string | undefined): Line[] {
  const lines = new Map<string, Line>();
  const calculated = usable(graph.calculatedValues);
  const groups = graph.groupByColumn ?? [];
  const add = (name: string, row: Row, place: string, value: number, of: Pick<Line, "look" | "how" | "series">, parts?: [number, number]) => {
    const group = groups.map((g) => toText(valueAt(row, g)) || "—").join(" | ");
    const key = group ? `${name} (${group})` : name;
    const line = lines.get(key) ?? { name: key, at: new Map(), parts: new Map(), ...of };
    lines.set(key, line);
    const values = line.at.get(place) ?? [];
    values.push(value);
    line.at.set(place, values);
    if (parts) {
      const [up, down] = line.parts.get(place) ?? [0, 0];
      line.parts.set(place, [up + parts[0], down + parts[1]]);
    }
  };
  for (const source of rows) {
    const place = placeOf(source);
    if (place === undefined) continue;
    const row: Row = { ...source };
    (graph.series ?? []).forEach((s, i) => {
      // `count` counts the rows with a value of any type; the rest need numbers.
      const counted = (s.aggregationType ?? "count") === "count";
      const values = counted
        ? s.fields.some((f) => typeOf(valueAt(source, f)) !== null) ? [1] : []
        : fieldsOf(source, s.fields);
      if (values.length) add(labelOf(s, i), source, place, total(values), { look: s, how: s.aggregationType ?? "count", series: true });
    });
    for (const c of calculated) {
      const value = calculate(row, c);
      if (value === null) continue;
      const values = c.operator === "percent" || c.operator === "average" ? fieldsOf(row, c.fields!) : [];
      const parts: [number, number] | undefined = c.operator === "percent"
        ? [values[0]!, values[1]!]
        : c.operator === "average"
        ? [total(values), values.length]
        : undefined;
      add(c.name, source, place, value, { look: c, how: c.operator, series: false }, parts);
      row[c.name] = value;
    }
  }
  return [...lines.values()];
}

export interface Drawn {
  /** Rows of the chart: `x`, and one key per series. Empty when there is nothing to draw. */
  data: Row[];
  series: { key: string; label: string; look: Look }[];
  xIsDate: boolean;
}

/** What to draw: one row per place of the axis, or per slice in a pie (`label` and `value`). */
export function drawGraph(all: readonly Row[], graph: Graph): Drawn {
  const nothing: Drawn = { data: [], series: [], xIsDate: false };
  if (graph.chartType === "scatter") {
    const { xColumn, yColumn } = graph;
    if (!xColumn || !yColumn) return nothing;
    const data = all.flatMap((r) => {
      const [x, y] = [valueAt(r, xColumn), valueAt(r, yColumn)];
      return typeof x === "number" && typeof y === "number" ? [{ x, y, name: toText(r.objectId) }] : [];
    }).slice(0, graph.maxDataPoints ?? 1000);
    return { ...nothing, data };
  }
  const rows = all.slice(0, graph.maxDataPoints ?? 1000);
  if (graph.chartType === "pie" || graph.chartType === "doughnut") {
    const data = collect(rows, graph, () => "").map((l) => ({ label: l.name, value: settle(l, "") }));
    return data.some((d) => d.value !== 0) ? { ...nothing, data } : nothing;
  }
  const column = graph.xColumn;
  if (!column) return nothing;
  const dates = rows.map((r) => valueAt(r, column)).filter((v) => v !== null && v !== undefined);
  const xIsDate = dates.length > 0 && dates.every((v) => typeOf(v) === "Date" || column === "createdAt" || column === "updatedAt");
  const lines = collect(rows, graph, (row) => {
    const v = valueAt(row, column);
    return v === null || v === undefined ? undefined : toText(v);
  });
  const places = [...new Set(lines.flatMap((l) => [...l.at.keys()]))];
  const numeric = places.every((p) => p !== "" && Number.isFinite(Number(p)));
  places.sort((a, b) => (numeric ? Number(a) - Number(b) : a < b ? -1 : a > b ? 1 : 0));
  return {
    data: places.map((x) => ({ x, ...Object.fromEntries(lines.map((l, i) => [`s${i}`, settle(l, x)])) })),
    series: lines.map((l, i) => ({ key: `s${i}`, label: l.name, look: l.look })),
    xIsDate,
  };
}

/** Whether a graph has what its type needs, as Parse Dashboard asks. */
export function isDrawable(g: Graph): boolean {
  const values = !!g.series?.some((s) => s.fields.length) || !!usable(g.calculatedValues).length;
  if (g.chartType === "scatter") return !!g.xColumn && !!g.yColumn;
  return values && (g.chartType === "pie" || g.chartType === "doughnut" || !!g.xColumn);
}
