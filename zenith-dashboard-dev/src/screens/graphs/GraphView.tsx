import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { BarChart, ComboChart, DonutChart, EmptyState, LineChart, PieChart, RadarChart, ScatterChart } from "@zuccadev-labs/zuix/zui";
import { drawGraph, type Graph, type Row } from "@core/parse/graph";
import { localeAtom } from "@core/state/preferences";
import { insight } from "../../i18n/insight";

const NUMBER: Intl.NumberFormatOptions = { maximumFractionDigits: 2 };

/** A graph over some rows, with the theme's colours: a series keeps its own, whatever the others are. */
export default function GraphView({ graph, rows }: { graph: Graph; rows: readonly Row[] }) {
  const t = insight.useText();
  const locale = useAtomValue(localeAtom);
  const { data, series, xIsDate } = useMemo(() => drawGraph(rows, graph), [rows, graph]);
  if (!data.length) return <EmptyState size="sm" icon="chart-bar" headingLevel={3} title={t("nothingToDraw")} />;
  const names = graph.showAxisLabels !== false;
  const looks = [...graph.series ?? [], ...graph.calculatedValues ?? []];
  const common = {
    title: graph.title || t("graph"),
    description: names
      ? [
        graph.yAxisTitlePrimary && t("axisNames", { first: graph.yAxisTitlePrimary }),
        graph.yAxisTitleSecondary && t("axisNames2", { second: graph.yAxisTitleSecondary }),
      ].filter(Boolean).join(" ") || undefined
      : undefined,
    legend: graph.showLegend,
    locale,
    valueFormat: NUMBER,
    patterns: looks.some((l) => (l.lineStyle && l.lineStyle !== "solid") || (l.barStyle && l.barStyle !== "solid")),
  };
  const slices = data as { label: string; value: number }[];
  switch (graph.chartType) {
    case "pie":
      return <PieChart {...common} data={slices} />;
    case "doughnut":
      return <DonutChart {...common} data={slices} />;
    case "scatter":
      return (
        <ScatterChart
          {...common}
          data={data}
          xKey="x"
          yKey="y"
          labelKey="name"
          grid={graph.showGrid}
          xLabel={names ? graph.xColumn! : undefined}
          yLabel={names ? graph.yColumn! : undefined}
        />
      );
  }
  const axes = {
    ...common,
    data,
    xKey: "x",
    xLabel: names ? graph.xColumn! : undefined,
    grid: graph.showGrid,
    series: series.map(({ key, label }) => ({ key, label })),
  };
  if (graph.chartType === "radar") return <RadarChart {...axes} />;
  const xType = xIsDate ? "time" as const : "category" as const;
  const base = graph.chartType === "line" ? "line" as const : "bar" as const;
  if (series.some((s) => s.look.useSecondaryYAxis || (s.look.chartType && s.look.chartType !== base))) {
    return (
      <ComboChart
        {...axes}
        xType={xType}
        stacked={graph.isStacked}
        series={series.map(({ key, label, look }) => ({
          key,
          label,
          type: look.chartType === "bar" || look.chartType === "line" ? look.chartType : base,
          axis: look.useSecondaryYAxis ? "end" as const : "start" as const,
        }))}
      />
    );
  }
  return base === "line" ? <LineChart {...axes} xType={xType} markers /> : <BarChart {...axes} xType={xType} stacked={graph.isStacked} />;
}
