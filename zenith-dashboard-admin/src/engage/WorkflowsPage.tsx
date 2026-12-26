/** The work of several steps that the app does on its own, made on the server. */
import { useAtomValue, useSetAtom } from "jotai";
import { DataTable, EmptyState } from "@zuccadev-labs/zuix/zui";
import { useMoment } from "../books/show";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { useLinks } from "../ui/links";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { OnOff } from "./AutomationsPage";
import { flowsAtom } from "./data";
import { engageTexts } from "./texts";

export default function WorkflowsPage() {
  const t = engageTexts.useText();
  const c = texts.useText();
  const { locale } = useFormat();
  const moment = useMoment();
  const links = useLinks();
  const list = useAtomValue(flowsAtom);
  const reload = useSetAtom(flowsAtom);
  return (
    <Screen wide title={c("workflows")}>
      <Loaded of={list} reload={reload} rows={6}>
        {({ results }) =>
          results.length
            ? (
              <div className="book">
                <DataTable
                  framed
                  caption={c("workflows")}
                  captionHidden
                  locale={locale}
                  rows={results}
                  rowKey={(w) => w.name}
                  columns={[
                    {
                      key: "name",
                      header: t("name"),
                      pinned: "start",
                      render: (w) => (
                        <span className="book__name">
                          <a className="z-link" {...links.to(`workflows/${encodeURIComponent(w.name)}`)}>{w.name}</a>
                          {w.description ? <span className="quiet under">{w.description}</span> : null}
                        </span>
                      ),
                    },
                    { key: "status", header: t("status"), render: (w) => <OnOff on={w.enabled} /> },
                    { key: "starts", header: t("starts"), render: (w) => t(`t_${w.trigger.type}`) },
                    { key: "next", header: t("nextRun"), render: (w) => <span className="figure">{moment(w.nextRunAt)}</span> },
                  ]}
                />
              </div>
            )
            : <EmptyState icon="arrows-right-left" headingLevel={2} title={t("noFlows")} description={t("noFlowsHint")} />}
      </Loaded>
    </Screen>
  );
}
