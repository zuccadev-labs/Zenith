import { useAtom, useAtomValue } from "jotai";
import { type FormEvent, lazy, Suspense, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Alert, Badge, BarChart, Button, DataTable, EmptyState, Field, FileUpload, LineChart, PieChart, Skeleton, Textarea } from "@zuccadev-labs/zuix/zui";
import { csvOf } from "@core/parse/csv";
import { toText, typeOf } from "@core/parse/values";
import type { Graph } from "@core/parse/graph";
import { localeAtom } from "@core/state/preferences";
import {
  asksInput,
  canShareAtom,
  canWriteAtom,
  settingsAtom,
  fieldsOfAtom,
  type GraphColumn,
  type SavedView,
  MAX_GROUPS,
  viewCountsAtom,
  type ViewInput,
  viewInputAtom,
  viewOpenAtom,
  viewRowsAtom,
  viewsAtom,
} from "../../state";
import { insight } from "../../i18n/insight";
import { tools } from "../../i18n/tools";
import { zen, type ZenKey } from "../../i18n/zenith";
import { AppLink } from "../../ui/AppLink";
import { useSlug } from "../../ui/navigation";
import { Loaded, Page, Refresh } from "../../ui/Page";
import { plainValue, RichValue } from "../../ui/RichValue";
import { download } from "../browser/export";
import { useOpen } from "../zenith/parts";

const GraphView = lazy(() => import("../graphs/GraphView"));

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
    if (v.source.kind === "function") return v.source.name;
    const { measure, field, by, bucket } = v.source;
    return `${z(`measure_${measure}` as ZenKey)}${field ? ` ${field}` : ""}, ${z("groupBy").toLowerCase()} ${by}${bucket ? ` (${z(`bucket_${bucket}` as ZenKey).toLowerCase()})` : ""}`;
  };
}

function All() {
  const z = zen.useText();
  const slug = useSlug();
  const views = useAtomValue(viewsAtom);
  const counts = useAtomValue(viewCountsAtom);
  const open = useOpen();
  const question = useQuestion();
  const canShare = useAtomValue(canShareAtom);
  const here = z(useAtomValue(settingsAtom) ? "viewsShared" : "viewsHere");
  const create = canShare ? <Button variant="primary" icon="plus" onClick={() => open({ kind: "view" })}>{z("newView")}</Button> : null;
  return (
    <Page title={z("section_views")} actions={create}>
      {views.length
        ? (
          <>
            <p className="muted page__intro">{here}</p>
            <ul className="plain pieces">
              {views.map((v) => (
                <li key={v.id}>
                  <span className="stack">
                    <AppLink to={viewPath(slug, v.name)}>{v.name}</AppLink>
                    <span className="muted">{v.className ? <><span translate="no">{v.className}</span>.{" "}</> : null}{question(v)}</span>
                  </span>
                  {counts.has(v.id) ? <Badge>{counts.get(v.id)}</Badge> : null}
                </li>
              ))}
            </ul>
          </>
        )
        : <EmptyState icon="chart-bar" headingLevel={2} title={z("noViews")} description={`${z("noViewsHint")} ${here}`} />}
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
  const i = insight.useText();
  const canWrite = useAtomValue(canWriteAtom);
  const canShare = useAtomValue(canShareAtom);
  const inZenith = useAtomValue(settingsAtom) !== null;
  const [input, setInput] = useAtom(viewInputAtom);
  const refused = view.source.kind === "function" && !canWrite;
  const asking = asksInput(view) && !input;
  const editGraph = () =>
    open({
      kind: "graph",
      graph: view.graph,
      columns: columnsOf(rows.data ?? []),
      save: (graph) => change((all) => all.map((v) => (v.id === view.id ? { ...v, graph, show: "graph" } : v))),
      remove: view.graph && (() => change((all) => all.map((v) => (v.id === view.id ? { ...v, graph: undefined, show: "table" } : v)))),
    });
  return (
    <Page
      title={view.name}
      actions={
        <>
          {refused || asking ? null : (
            <>
              <Refresh onClick={reload} />
              {input ? <Button icon="arrow-path" onClick={() => setInput(null)}>{i("changeInput")}</Button> : null}
              {canShare ? <Button icon="chart-bar" disabled={!rows.data?.length} onClick={editGraph}>{i(view.graph ? "editGraph" : "newGraph")}</Button> : null}
            </>
          )}
          {canShare
            ? (
              <>
                <Button icon="pencil" onClick={() => open({ kind: "view", view, saved: view.name })}>{t("edit")}</Button>
                <Button
                  icon="trash"
                  onClick={() =>
                    open({
                      kind: "confirm",
                      title: z("deleteView", { name: view.name }),
                      description: z(inZenith ? "deleteViewHintShared" : "deleteViewHint"),
                      action: t("remove"),
                      danger: true,
                      run: async () => {
                        change((all) => all.filter((v) => v.id !== view.id));
                        await navigate(viewPath(slug));
                      },
                    })}
                >
                  {t("remove")}
                </Button>
              </>
            )
            : null}
        </>
      }
    >
      <p className="page__intro">
        <AppLink to={viewPath(slug)}>{z("back")}</AppLink>
        <span className="muted">{" · "}{view.className ? <><span translate="no">{view.className}</span>.{" "}</> : null}{question(view)}</span>
      </p>
      {refused
        ? <Alert tone="info">{i("functionReadOnly")}</Alert>
        : asking
        ? <Ask view={view} onAsk={setInput} />
        : <Loaded of={rows} reload={reload}>{(list) => (
          <>
            {view.source.kind === "group" && list.length >= MAX_GROUPS ? <p className="muted">{z("firstGroups", { n: MAX_GROUPS })}</p> : null}
            <Result view={view} rows={list} />
          </>
        )}</Loaded>}
    </Page>
  );
}

type Rows = Record<string, unknown>[];
/** A chart without a title takes the name of its view. */
const named = (graph: Graph, title: string): Graph => ({ ...graph, title: graph.title || title });

/** The columns of an answer, with the type of the first value each one has. */
function columnsOf(rows: Rows): GraphColumn[] {
  const types = new Map<string, GraphColumn["type"]>();
  for (const row of rows) {
    for (const [name, value] of Object.entries(row)) {
      const type = typeOf(value);
      if (type && !types.has(name)) types.set(name, type);
    }
  }
  return [...types].map(([name, type]) => ({ name, type }));
}

/** Zenith reads bodies of up to 1 MiB, and base64 makes a file a third larger. */
const MAX_FILE = 700 * 1024;

/** The text and the file a view of a function asks for, sent as Parse Dashboard does: `{ text, fileData }`. */
function Ask({ view, onAsk }: { view: SavedView; onAsk: (input: ViewInput) => void }) {
  const i = insight.useText();
  const locale = useAtomValue(localeAtom);
  const source = view.source as Extract<SavedView["source"], { kind: "function" }>;
  const [text, setText] = useState("");
  const [file, setFile] = useState<File>();
  const [tooBig, setTooBig] = useState<string>();
  const size = new Intl.NumberFormat(locale, { style: "unit", unit: "kilobyte" }).format(MAX_FILE / 1024);
  const ready = (!source.text || !!text.trim()) && (!source.file || !!file);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    let data = "";
    if (file) for (const byte of new Uint8Array(await file.arrayBuffer())) data += String.fromCharCode(byte);
    onAsk({
      ...(source.text ? { text } : {}),
      ...(file ? { fileData: { name: file.name, type: file.type, size: file.size, data: btoa(data) } } : {}),
    });
  };
  return (
    <form className="dash-form ask" onSubmit={(e) => void submit(e)}>
      <h2 className="section__title">{i("inputTitle")}</h2>
      {source.text ? <Field label={i("inputText")}><Textarea autoFocus rows={3} autoRows value={text} onChange={(e) => setText(e.target.value)} /></Field> : null}
      {source.file
        ? (
          <Field label={i("inputFile")} hint={i("inputFileHint", { size })} error={tooBig ? i("inputTooBig", { name: tooBig, size }) : undefined}>
            <FileUpload
              maxSize={MAX_FILE}
              showFiles
              files={file ? [file] : []}
              onFiles={([next]) => (setFile(next), setTooBig(undefined))}
              onReject={([next]) => setTooBig(next?.name)}
              onRemove={() => setFile(undefined)}
            />
          </Field>
        )
        : null}
      <div className="dash-row"><Button type="submit" variant="primary" disabled={!ready}>{i("runView")}</Button></div>
    </form>
  );
}

function Result({ view, rows }: { view: SavedView; rows: Rows }) {
  const z = zen.useText();
  const i = insight.useText();
  const locale = useAtomValue(localeAtom);
  const fieldsOf = useAtomValue(fieldsOfAtom);
  const columns = useMemo(() => [...new Set(rows.flatMap((r) => Object.keys(r)))], [rows]);
  const group = view.source.kind === "group" ? view.source : undefined;
  const label = (row: Record<string, unknown>) => (row.objectId === undefined || row.objectId === null ? z("empty") : toText(row.objectId));
  if (!rows.length) return <EmptyState icon="chart-bar" headingLevel={2} title={z("noAnswer")} description={z("noAnswerHint")} />;
  if (view.show === "graph" && view.graph) {
    return <Suspense fallback={<Skeleton pattern="chart" />}><GraphView graph={named(view.graph, view.name)} rows={rows} /></Suspense>;
  }
  const measured = rows.filter((r) => typeof r.value === "number");
  if (view.show !== "table" && measured.length) {
    if (view.show === "pie") {
      return (
        <PieChart
          title={view.name}
          locale={locale}
          data={measured.map((r) => ({ label: label(r), value: r.value as number }))}
        />
      );
    }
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
  // Grouping by a pointer gives the id of what it points to, as in Parse: the schema says of which class.
  const target = group && fieldsOf(view.className)?.[group.by]?.targetClass;
  const header = (c: string) => (group ? (c === "objectId" ? group.by : z(`measure_${group.measure}` as ZenKey)) : c === "objectId" ? "_id" : c);
  const plain = (r: Record<string, unknown>, c: string) => (c === "objectId" && typeof r[c] !== "number" ? label(r) : plainValue(r[c]));
  const save = () =>
    // The mark tells spreadsheets that the file is UTF-8.
    download(`${view.name}.csv`, ["\uFEFF", csvOf([columns.map(header), ...rows.map((r) => columns.map((c) => plain(r, c)))])], "text/csv");
  return (
    <>
    <DataTable
      caption={view.name}
      captionHidden
      rows={rows}
      rowKey={(_, i) => i}
      columns={columns.map((c) => ({
        key: c,
        header: header(c),
        sortable: true,
        align: rows.every((r) => r[c] === undefined || typeof r[c] === "number") ? "end" as const : undefined,
        accessor: (r: Record<string, unknown>) => plain(r, c) as string | number,
        render: (r: Record<string, unknown>) =>
          c === "objectId" && (r[c] === null || r[c] === undefined)
            ? z("empty")
            : <RichValue value={c === "objectId" && target && typeof r[c] === "string" ? { __type: "Pointer", className: target, objectId: r[c] } : r[c]} />,
      }))}
    />
    <Button variant="ghost" size="sm" icon="arrow-down-tray" onClick={save}>{i("exportView")}</Button>
    </>
  );
}
