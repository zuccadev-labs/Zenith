import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { lazy, Suspense } from "react";
import { Button, EmptyState, IconButton, Select, Skeleton } from "@zuccadev-labs/zuix/zui";
import type { Graph } from "@core/parse/graph";
import { insight } from "../../i18n/insight";
import { canShareAtom, dialogAtom, graphAtom, graphOpenAtom, graphsAtom, rowsAtom, schemaAtom } from "../../state";

const GraphView = lazy(() => import("../graphs/GraphView"));

export function GraphToggle() {
  const t = insight.useText();
  const [open, setOpen] = useAtom(graphOpenAtom);
  return <IconButton icon="chart-bar" label={t("graphPanel")} aria-pressed={open} onClick={() => setOpen(!open)} />;
}

/** Charts of the rows on screen, as Parse Dashboard's graph panel: they follow the filter, the order and the page. */
export function GraphPanel() {
  const t = insight.useText();
  const open = useAtomValue(graphOpenAtom);
  const { fields } = useAtomValue(schemaAtom)!;
  const { data: rows } = useAtomValue(rowsAtom);
  const [graphs, change] = useAtom(graphsAtom);
  const [graph, choose] = useAtom(graphAtom);
  const dialog = useSetAtom(dialogAtom);
  const canShare = useAtomValue(canShareAtom);
  if (!open || !rows) return null;
  const edit = (from?: Graph) =>
    dialog({
      kind: "graph",
      graph: from,
      columns: Object.entries(fields).filter(([, f]) => f.type !== "ACL" && f.type !== "Relation").map(([name, f]) => ({ name, type: f.type })),
      save: (next) => {
        change((all) => (from ? all.map((g) => (g.id === from.id ? next : g)) : [...all, next]));
        choose(next.id);
      },
      remove: from && (() => change((all) => all.filter((g) => g.id !== from.id))),
    });
  return (
    <aside className="info graphs" aria-label={t("graphPanel")}>
      {graph
        ? (
          <>
            <div className="graphs__head">
              <Select
                aria-label={t("graphs")}
                value={graph.id}
                onValueChange={choose}
                options={graphs.map((g, i) => ({ value: g.id, label: g.title || `${t("graph")} ${i + 1}` }))}
              />
              {canShare
                ? (
                  <>
                    <IconButton icon="pencil" label={t("editGraph")} onClick={() => edit(graph)} />
                    <IconButton icon="plus" label={t("newGraph")} onClick={() => edit()} />
                  </>
                )
                : null}
            </div>
            <Suspense fallback={<Skeleton pattern="card" />}><GraphView graph={graph} rows={rows} /></Suspense>
            <p className="muted">{t("graphOver", { count: rows.length })}</p>
          </>
        )
        : (
          <EmptyState
            size="sm"
            icon="chart-bar"
            headingLevel={2}
            title={t("noGraph")}
            description={t("noGraphHint")}
            action={canShare ? <Button variant="primary" icon="plus" onClick={() => edit()}>{t("newGraph")}</Button> : undefined}
          />
        )}
    </aside>
  );
}
