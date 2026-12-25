import { useAtom, useAtomValue } from "jotai";
import { useMemo } from "react";
import { useNavigate, useParams } from "react-router";
import { BarChart, Button, DataTable, EmptyState, LineChart } from "@zuccadev-labs/zuix/zui";
import { toText } from "@core/parse/values";
import { localeAtom } from "@core/state/preferences";
import { type SavedView, viewOpenAtom, viewRowsAtom, viewsAtom } from "../../state";
import { tools } from "../../i18n/tools";
import { zen, type ZenKey } from "../../i18n/zenith";
import { AppLink } from "../../ui/AppLink";
import { useSlug } from "../../ui/navigation";
import { Loaded, Page, Refresh } from "../../ui/Page";
import { useOpen } from "../zenith/parts";

export const viewPath = (slug: string, name = "") => `/apps/${encodeURIComponent(slug)}/views${name ? `/${encodeURIComponent(name)}` : ""}`;

export default function Views() {
  const { name } = useParams();
  const view = useAtomValue(viewOpenAtom);
  return name && view ? <One view={view} /> : <All />;
}

/** The question in words: «The sum of price, for each releasedAt (month)». */
function useQuestion() {
  const z = zen.useText();
  return (v: SavedView): string => {
    if (v.source.kind === "pipeline") return z("kind_pipeline");
    const { measure, field, by, bucket } = v.source;
    return `${z(`measure_${measure}` as ZenKey)}${field ? ` ${field}` : ""}, ${z("groupBy").toLowerCase()} ${by}${bucket ? ` (${z(`bucket_${bucket}` as ZenKey).toLowerCase()})` : ""}`;
  };
}

function All() {
  const z = zen.useText();
  const slug = useSlug();
  const views = useAtomValue(viewsAtom);
  const open = useOpen();
  const question = useQuestion();
  const create = <Button variant="primary" icon="plus" onClick={() => open({ kind: "view" })}>{z("newView")}</Button>;
  return (
    <Page title={z("section_views")} actions={create}>
      {views.length
        ? (
          <>
            <p className="muted page__intro">{z("viewsHere")}</p>
            <ul className="plain pieces">
              {views.map((v) => (
                <li key={v.name}>
                  <span className="stack">
                    <AppLink to={viewPath(slug, v.name)}>{v.name}</AppLink>
                    <span className="muted"><span translate="no">{v.className}</span>. {question(v)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )
        : <EmptyState icon="chart-bar" headingLevel={2} title={z("noViews")} description={`${z("noViewsHint")} ${z("viewsHere")}`} />}
    </Page>
  );
}

function One({ view }: { view: SavedView }) {
  const z = zen.useText();
  const t = tools.useText();
  const slug = useSlug();
  const navigate = useNavigate();
  const open = useOpen();
  const question = useQuestion();
  const [, change] = useAtom(viewsAtom);
  const [rows, reload] = useAtom(viewRowsAtom);
  return (
    <Page
      title={view.name}
      actions={
        <>
          <Refresh onClick={reload} />
          <Button icon="pencil" onClick={() => open({ kind: "view", view, saved: view.name })}>{t("edit")}</Button>
          <Button
            icon="trash"
            onClick={() =>
              open({
                kind: "confirm",
                title: z("deleteView", { name: view.name }),
                description: z("deleteViewHint"),
                action: t("remove"),
                danger: true,
                run: async () => {
                  change((all) => all.filter((v) => v.name !== view.name));
                  await navigate(viewPath(slug));
                },
              })}
          >
            {t("remove")}
          </Button>
        </>
      }
    >
      <p className="page__intro">
        <AppLink to={viewPath(slug)}>{z("back")}</AppLink>
        <span className="muted">{" · "}<span translate="no">{view.className}</span>. {question(view)}</span>
      </p>
      <Loaded of={rows} reload={reload}>{(list) => <Result view={view} rows={list} />}</Loaded>
    </Page>
  );
}

function Result({ view, rows }: { view: SavedView; rows: Record<string, unknown>[] }) {
  const z = zen.useText();
  const locale = useAtomValue(localeAtom);
  const columns = useMemo(() => [...new Set(rows.flatMap((r) => Object.keys(r)))], [rows]);
  const group = view.source.kind === "group" ? view.source : undefined;
  const label = (row: Record<string, unknown>) => (row.objectId === undefined || row.objectId === null ? z("empty") : toText(row.objectId));
  if (!rows.length) return <EmptyState icon="chart-bar" headingLevel={2} title={z("noAnswer")} description={z("noAnswerHint")} />;
  const measured = rows.filter((r) => typeof r.value === "number");
  if (view.show !== "table" && measured.length) {
    const common = {
      data: measured.map((r) => ({ name: label(r), value: r.value })),
      xKey: "name",
      xType: "category" as const,
      series: [{ key: "value", label: group?.field ? `${z(`measure_${group.measure}` as ZenKey)} ${group.field}` : z("measure_count") }],
      title: view.name,
      locale,
    };
    return view.show === "line" ? <LineChart {...common} markers /> : <BarChart {...common} />;
  }
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 4 });
  const header = (c: string) => (group ? (c === "objectId" ? group.by : z(`measure_${group.measure}` as ZenKey)) : c === "objectId" ? "_id" : c);
  return (
    <DataTable
      caption={view.name}
      captionHidden
      rows={rows}
      rowKey={(_, i) => i}
      exportable
      columns={columns.map((c) => ({
        key: c,
        header: header(c),
        sortable: true,
        align: rows.every((r) => r[c] === undefined || typeof r[c] === "number") ? "end" as const : undefined,
        accessor: (r: Record<string, unknown>) => (typeof r[c] === "number" ? r[c] : c === "objectId" ? label(r) : toText(r[c])),
        render: (r: Record<string, unknown>) => (typeof r[c] === "number" ? number.format(r[c]) : <span className="wrap">{c === "objectId" ? label(r) : toText(r[c])}</span>),
      }))}
    />
  );
}
