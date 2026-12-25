import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useRef, useState } from "react";
import { useHref } from "react-router";
import { Alert, Button, CodeBlock, ConfirmDialog, ErrorBoundary, IconButton, Select, Skeleton, useToast } from "@zuccadev-labs/zuix/zui";
import { toText } from "@core/parse/values";
import { useAction } from "@core/ui/use-action";
import {
  appAtom,
  askPanelAtom,
  autoScrollAtom,
  INFO_ROWS,
  infoOpenAtom,
  infoRowIdsAtom,
  infoRowsAtom,
  panelActionAtom,
  panelDataAtom,
  type PanelItem,
  panelsAtom,
  type Segment,
  writeOf,
} from "../../state";
import { texts } from "../../i18n";
import { zen } from "../../i18n/zenith";
import { Media } from "../../ui/Media";
import { useSlug } from "../../ui/navigation";
import { Loaded } from "../../ui/Page";
import { linkOf } from "../../ui/RichValue";
import { panelStyle } from "./panel-style";
import { useAutoScroll } from "./use-auto-scroll";

export function InfoToggle() {
  const z = zen.useText();
  const [open, setOpen] = useAtom(infoOpenAtom);
  if (!useAtomValue(panelsAtom).length) return null;
  return <IconButton id="info-toggle" icon="information-circle" label={z("info")} aria-pressed={open} onClick={() => setOpen(!open)} />;
}

/** What Cloud Code says about the row the operator is on, and the ones under it: Parse Dashboard's `infoPanel`. */
export function InfoPanel() {
  const open = useAtomValue(infoOpenAtom);
  const panels = useAtomValue(panelsAtom);
  return open && panels.length ? <Panels /> : null;
}

function Panels() {
  const z = zen.useText();
  const ids = useAtomValue(infoRowIdsAtom);
  const [data, reload] = useAtom(panelDataAtom);
  const [rows, setRows] = useAtom(infoRowsAtom);
  const [scroll, setScroll] = useAtom(autoScrollAtom);
  const box = useRef<HTMLElement>(null);
  useAutoScroll(box, scroll, setScroll);
  return (
    <aside ref={box} id="info-panel" className="info" data-rows={rows} aria-label={z("info")}>
      <div className="info__head">
        <Select
          size="sm"
          block={false}
          aria-label={z("infoRows")}
          value={String(rows)}
          onValueChange={(v) => setRows(Number(v))}
          options={INFO_ROWS.map((n) => ({ value: String(n), label: z("infoRowCount", { count: n }) }))}
        />
        <Button size="sm" variant="ghost" icon="arrow-down" aria-pressed={scroll.on} onClick={() => setScroll({ ...scroll, on: !scroll.on })}>
          {z("autoScroll")}
        </Button>
        <IconButton size="sm" icon="arrow-path" label={z("infoReload")} disabled={!ids.length} onClick={reload} />
      </div>
      {scroll.on ? <p className="muted">{z("autoScrollHint")}</p> : null}
      {!ids.length
        ? <p className="muted">{z("infoPick")}</p>
        : (
          <Loaded of={data} reload={reload}>
            {(list) => (
              // The function's answer is data: one that cannot be drawn takes this panel, never the page.
              <ErrorBoundary resetKey={list} title={z("panelBroken")} message={z("panelBrokenHint")} retryLabel={z("infoReload")}>
              <div className="info__rows">
                {list.map(({ objectId, panels }) => (
                  <div key={objectId} className="info__row">
                    {list.length > 1 ? <p className="muted wrap">{objectId}</p> : null}
                    {panels.map((p) => (
                      <section key={p.title}>
                        <h2 className="section__title">{p.title}</h2>
                        <Segments of={p.segments} id={objectId} />
                      </section>
                    ))}
                  </div>
                ))}
              </div>
              </ErrorBoundary>
            )}
          </Loaded>
        )}
    </aside>
  );
}

function Segments({ of, id }: { of: Segment[]; id: string }) {
  const z = zen.useText();
  if (!of.length) return <p className="muted">{z("infoEmpty")}</p>;
  return of.map((s, i) => (
    <div key={i} className="info__segment" style={panelStyle(s.style)}>
      {s.title ? <h3 style={panelStyle(s.titleStyle)}>{s.title}</h3> : null}
      {(Array.isArray(s.items) ? s.items : []).map((item, j) => <Item key={j} item={item} id={id} />)}
    </div>
  ));
}

function Item({ item, id }: { item: PanelItem; id: string }) {
  const style = panelStyle(item.style);
  switch (item.type) {
    case "keyValue":
      return <Pair item={item} />;
    case "table":
      if (!Array.isArray(item.columns) || !Array.isArray(item.rows)) return null;
      return (
        <div className="info__table" role="region" tabIndex={0} aria-label={item.columns.map((c) => c.name).join(", ")}>
          <table style={style}>
            <thead><tr>{item.columns.map((c) => <th key={c.name} scope="col">{c.name}</th>)}</tr></thead>
            <tbody>{item.rows.map((r, i) => <tr key={i}>{item.columns!.map((c) => <td key={c.name}>{toText(r[c.name])}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    case "image":
    case "video":
    case "audio":
      return <div className="info__media" style={style}><Media kind={item.type} url={item.url} alt={item.text} /></div>;
    case "button":
      return <ActionButton item={item} />;
    // Parse Dashboard's guide says `infoPanel` and its code reads `panel`.
    case "panel":
    case "infoPanel":
      return typeof item.cloudCodeFunction === "string" ? <SubPanel item={item} id={id} /> : null;
  }
  return item.text ? <p className="wrap" style={style}>{toText(item.text)}</p> : null;
}

function Pair({ item }: { item: PanelItem }) {
  const t = texts.useText();
  const { toast } = useToast();
  const app = useHref(`/apps/${encodeURIComponent(useSlug())}`);
  const values = [item, ...(Array.isArray(item.values) ? item.values : [])];
  const copy = () =>
    navigator.clipboard.writeText(values.map((v) => toText(v.value)).join(" ")).then(
      () => toast({ title: t("copied"), intent: "success" }),
      () => toast({ title: t("copyFailed"), intent: "danger" }),
    );
  return (
    <div className="info__pair" style={panelStyle(item.style)}>
      <span className="muted">{item.key}</span>
      <span className="wrap">
        {values.map((v, i) => {
          const to = linkOf({ url: v.url, isRelativeUrl: v.isRelativeUrl }, app);
          const text = toText(v.value);
          return <span key={i}>{i ? " " : ""}{to ? <a href={to} target="_blank" rel="noreferrer">{text}</a> : text}</span>;
        })}
      </span>
      <IconButton size="xs" icon="copy" label={`${t("copyValue")}: ${item.key ?? ""}`} onClick={() => void copy()} />
    </div>
  );
}

function ActionButton({ item }: { item: PanelItem }) {
  const z = zen.useText();
  const act = useSetAtom(panelActionAtom);
  const t = texts.useText();
  const app = useAtomValue(appAtom)!;
  const [answer, setAnswer] = useState<unknown>();
  const [asking, setAsking] = useState(false);
  const write = writeOf(item.action, app.serverURL);
  const run = useAction(async () => {
    setAnswer(undefined);
    setAnswer(await act(item.action) ?? z("actionDone"));
  });
  return (
    <div className="info__action">
      <Button size="sm" variant="secondary" loading={run.busy} style={panelStyle(item.style)} onClick={() => (write ? setAsking(true) : void run.start())}>
        {item.text || z("actionRun")}
      </Button>
      {write
        ? (
          <ConfirmDialog
            open={asking}
            onOpenChange={setAsking}
            title={z("actionWrites", { app: app.appName })}
            description={<><code className="wrap" translate="no">{write.method} {write.path}</code><br />{z("actionWritesHint")}</>}
            confirmLabel={item.text || z("actionRun")}
            cancelLabel={t("cancel")}
            onConfirm={() => void run.start()}
          />
        )
        : null}
      {run.error ? <Alert tone="danger" role="alert">{run.error}</Alert> : null}
      {answer === undefined
        ? null
        : (
          <div role="status">
            <CodeBlock code={typeof answer === "string" ? answer : JSON.stringify(answer, null, 2)} label={z("actionAnswer")} maxHeight="16rem" wrap />
          </div>
        )}
    </div>
  );
}

/** A panel inside another: its function runs when it is opened. */
function SubPanel({ item, id }: { item: PanelItem; id: string }) {
  const z = zen.useText();
  const ask = useSetAtom(askPanelAtom);
  const [open, setOpen] = useState(false);
  const [segments, setSegments] = useState<Segment[]>();
  const load = useAction(async () => {
    setSegments(undefined);
    setSegments(await ask(item.cloudCodeFunction!, id));
  });
  const toggle = () => {
    if (!open && !segments) void load.start();
    setOpen(!open);
  };
  return (
    <div className="info__sub">
      <div className="info__subhead" style={panelStyle(item.style)}>
        <Button size="sm" variant="ghost" icon={open ? "chevron-down" : "chevron-right"} aria-expanded={open} onClick={toggle}>
          {item.title ?? item.cloudCodeFunction}
        </Button>
        {open ? <IconButton size="xs" icon="arrow-path" label={z("infoReload")} loading={load.busy} onClick={() => void load.start()} /> : null}
      </div>
      {!open ? null : load.error ? <Alert tone="danger" role="alert">{load.error}</Alert> : segments ? <Segments of={segments} id={id} /> : <Skeleton />}
    </div>
  );
}
