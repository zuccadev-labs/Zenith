import { useAtom, useAtomValue } from "jotai";
import { IconButton } from "@zuccadev-labs/zuix/zui";
import { toText } from "@core/parse/values";
import { classNameAtom, infoOpenAtom, inspectedAtom, type Panel, panelDataAtom, type PanelItem, panelsAtom } from "../../state";
import { zen } from "../../i18n/zenith";
import { Loaded } from "../../ui/Page";

export function InfoToggle() {
  const z = zen.useText();
  const [open, setOpen] = useAtom(infoOpenAtom);
  if (!useAtomValue(panelsAtom).length) return null;
  return <IconButton icon="information-circle" label={z("info")} aria-pressed={open} onClick={() => setOpen(!open)} />;
}

/** What Cloud Code says about the row the operator is on: Parse Dashboard's `infoPanel`. */
export function InfoPanel() {
  const z = zen.useText();
  const open = useAtomValue(infoOpenAtom);
  const panels = useAtomValue(panelsAtom);
  const row = useAtomValue(inspectedAtom);
  const className = useAtomValue(classNameAtom);
  const [data, reload] = useAtom(panelDataAtom);
  if (!open || !panels.length) return null;
  return (
    <aside className="info" aria-label={z("info")}>
      {row?.className !== className
        ? <p className="muted">{z("infoPick")}</p>
        : <Loaded of={data} reload={reload}>{(list) => list.map((p) => <PanelView key={p.title} panel={p} />)}</Loaded>}
    </aside>
  );
}

function PanelView({ panel }: { panel: Panel }) {
  const z = zen.useText();
  return (
    <section>
      <h2 className="section__title">{panel.title}</h2>
      {panel.segments.length
        ? panel.segments.map((s, i) => (
          <div key={i} className="info__segment">
            {s.title ? <h3>{s.title}</h3> : null}
            {(s.items ?? []).map((item, j) => <Item key={j} item={item} />)}
          </div>
        ))
        : <p className="muted">{z("infoEmpty")}</p>}
    </section>
  );
}

/** Only web addresses become links: the text comes from data. */
const web = (url: unknown): url is string => typeof url === "string" && /^https?:\/\//i.test(url);

function Item({ item }: { item: PanelItem }) {
  const z = zen.useText();
  if (item.type === "keyValue") {
    const value = toText(item.value);
    return (
      <p className="info__pair">
        <span className="muted">{item.key}</span>
        {web(item.url) ? <a href={item.url} target="_blank" rel="noreferrer">{value}</a> : <span className="wrap">{value}</span>}
      </p>
    );
  }
  if (item.type === "table" && Array.isArray(item.columns) && Array.isArray(item.rows)) {
    return (
      <div className="info__table" role="region" tabIndex={0} aria-label={item.columns.map((c) => c.name).join(", ")}>
        <table>
          <thead><tr>{item.columns.map((c) => <th key={c.name} scope="col">{c.name}</th>)}</tr></thead>
          <tbody>{item.rows.map((r, i) => <tr key={i}>{item.columns!.map((c) => <td key={c.name}>{toText(r[c.name])}</td>)}</tr>)}</tbody>
        </table>
      </div>
    );
  }
  // Images, video and audio from other servers are blocked by the page's policy: their address is offered instead.
  if (web(item.url)) return <p><a href={item.url} target="_blank" rel="noreferrer">{item.text ?? z("openLink")}</a></p>;
  return item.text ? <p className="wrap">{item.text}</p> : null;
}
