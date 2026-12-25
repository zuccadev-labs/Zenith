/** The month a usage is of, its file for billing, and what one customer has used in it. */
import { useAtomValue, useSetAtom } from "jotai";
import { BarChart, BarList, MonthPicker } from "@zuccadev-labs/zuix/zui";
import { Icon } from "@zuccadev-labs/zuix/zicon/core";
import { base } from "@core/api/client";
import { useFormat } from "../format";
import { zenithAtom } from "../state";
import { Loaded } from "../ui/Loaded";
import { appsAtom, customerUsageAtom, daysOf, monthAtom, nameOfApp } from "./data";
import { customerTexts } from "./texts";

/** `now` is the month Zenith answered with. */
export function Month({ now }: { now: string }) {
  const t = customerTexts.useText();
  const f = useFormat();
  const month = useAtomValue(monthAtom) ?? now;
  const setMonth = useSetAtom(monthAtom);
  return (
    <MonthPicker
      aria-label={t("month")}
      block={false}
      value={month}
      max={new Date().toISOString().slice(0, 7)}
      locale={f.locale}
      onValueChange={(m) => m && setMonth(m.slice(0, 7))}
    />
  );
}

/** Zenith writes the file as it goes: a link lets the browser save it without holding it all. */
export function Download({ month, customer }: { month: string; customer?: string }) {
  const t = customerTexts.useText();
  const zenith = useAtomValue(zenithAtom)!;
  const query = new URLSearchParams({ month, ...(customer ? { tenantId: customer } : {}) });
  return (
    <a className="z-btn z-btn--secondary" href={`${base()}${zenith.path}/z/admin/usage.csv?${query}`} download>
      <Icon name="arrow-down-tray" />
      {t("download")}
    </a>
  );
}

export function CustomerUsage({ id }: { id: string }) {
  const t = customerTexts.useText();
  const f = useFormat();
  const usage = useAtomValue(customerUsageAtom);
  const reload = useSetAtom(customerUsageAtom);
  const apps = useAtomValue(appsAtom).data;
  if (usage.data === null) return null;
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>{t("requests")}</h2>
        {usage.data ? <Month now={usage.data.month} /> : null}
      </div>
      <Loaded of={usage} reload={reload} rows={4}>
        {(u) => {
          const { ok, error, denied, billable } = u!.totals;
          const byApp = Object.entries(u!.byMicroApp ?? {}).filter(([app, n]) => app !== "-" && n.ok + n.error);
          if (!ok && !error && !denied) return <p className="quiet">{t("noUsageHere", { month: f.monthYear(u!.month) })}</p>;
          return (
            <div className="stack">
              <BarChart
                framed={false}
                title={t("perDay")}
                data={daysOf(u!)}
                xKey="day"
                xLabel={t("day")}
                series={[{ key: "requests", label: t("requests") }]}
                locale={f.locale}
                height={180}
              />
              {byApp.length > 1
                ? (
                  <BarList
                    label={t("byApp")}
                    locale={f.locale}
                    sort="desc"
                    items={byApp.map(([app, n]) => ({ label: nameOfApp(apps, app), value: n.ok + n.error }))}
                  />
                )
                : null}
              <div className="panel__head">
                <p className="quiet tight">{t("totals", { billable: f.number(billable), refused: f.number(denied) })}</p>
                <Download month={u!.month} customer={id} />
              </div>
            </div>
          );
        }}
      </Loaded>
    </section>
  );
}
