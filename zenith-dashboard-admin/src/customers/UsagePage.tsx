/** How much each customer uses, month by month, and the file to bill it. */
import { useAtomValue, useSetAtom } from "jotai";
import { DataTable, EmptyState } from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { PAGE } from "../ui/list";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { type Counts, usageAtom } from "./data";
import { CustomerLink } from "./show";
import { customerTexts } from "./texts";
import { Download, Month } from "./Usage";

const NOBODY = "-";

export default function UsagePage() {
  const t = customerTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const usage = useAtomValue(usageAtom);
  const reload = useSetAtom(usageAtom);
  const month = usage.data?.month;
  const figure = (key: keyof Counts, header: string) => ({
    key,
    header,
    align: "end" as const,
    sortable: true,
    accessor: (r: Counts) => r[key],
    render: (r: Counts) => <span className="figure">{f.number(r[key])}</span>,
  });
  return (
    <Screen
      wide
      title={c("usage")}
      actions={month ? <div className="dash-row"><Month now={month} /><Download month={month} /></div> : null}
    >
      <Loaded of={usage} reload={reload} rows={8}>
        {(u) => {
          const rows = Object.entries(u.byTenant ?? {}).map(([id, n]) => ({ id, name: id === NOBODY ? t("noOne") : u.names?.[id], ...n }));
          if (!rows.length) {
            return (
              <EmptyState
                icon="chart-bar"
                headingLevel={2}
                title={t("noUsage", { month: f.monthYear(u.month) })}
                description={t("noUsageHint")}
              />
            );
          }
          return (
            <div className="stack book" aria-busy={usage.status === "loading"}>
              <p className="quiet tight">{t("usageHint")}</p>
              <DataTable
                framed
                caption={`${c("usage")}, ${f.monthYear(u.month)}`}
                captionHidden
                locale={f.locale}
                rows={rows}
                rowKey={(r) => r.id}
                pageSize={rows.length > PAGE ? PAGE : undefined}
                defaultSort={{ key: "ok", direction: "desc" }}
                columns={[
                  {
                    key: "customer",
                    header: t("customer"),
                    pinned: "start",
                    sortable: true,
                    accessor: (r) => r.name ?? "",
                    render: (r) => (
                      <span className="book__name">
                        {r.id === NOBODY
                          ? <span className="quiet">{r.name}</span>
                          : r.name
                          ? <CustomerLink id={r.id}>{r.name}</CustomerLink>
                          : <span className="quiet">{t("deletedCustomer")} ({r.id})</span>}
                      </span>
                    ),
                  },
                  figure("ok", t("answered")),
                  figure("error", t("failed")),
                  figure("denied", t("refused")),
                ]}
              />
            </div>
          );
        }}
      </Loaded>
    </Screen>
  );
}
