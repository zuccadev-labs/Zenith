import { useAtomValue } from "jotai";
import { useEffect, useMemo, useState } from "react";
import { Checkbox, EmptyState, LogConsole, Select } from "@zuccadev-labs/zuix/zui";
import { localeAtom } from "@core/state/preferences";
import { appAtom, logQueryAtom, logsAtom } from "../../state";
import { useAtom, useSetAtom } from "jotai";
import { tools } from "../../i18n/tools";
import { Loaded, Page, Refresh } from "../../ui/Page";

const LEVELS = ["debug", "info", "warn", "error"] as const;
// The console's time column takes twelve characters: the time alone, or the day and the minute.
const DAY_AND_TIME = { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false } as const;
const PERIODS = ["hour", "day", "week", "all"] as const;

export default function Logs() {
  const t = tools.useText();
  const locale = useAtomValue(localeAtom);
  const app = useAtomValue(appAtom)!;
  const [query, setQuery] = useAtom(logQueryAtom);
  const logs = useAtomValue(logsAtom);
  const reload = useSetAtom(logsAtom);
  const [live, setLive] = useState(true);
  useEffect(() => {
    if (!live) return;
    const id = setInterval(() => document.visibilityState === "visible" && reload(), 4000);
    return () => clearInterval(id);
  }, [live, reload]);
  const levels = useMemo(() => LEVELS.slice(LEVELS.indexOf(query.level)), [query.level]);
  return (
    <Page
      title={t("section_logs")}
      actions={
        <>
          <Checkbox checked={live} onCheckedChange={(v) => setLive(v === true)}>{t("live")}</Checkbox>
          <Select
            aria-label={t("level")}
            size="sm"
            block={false}
            value={query.level}
            options={LEVELS.map((value) => ({ value, label: value }))}
            onValueChange={(level) => setQuery({ ...query, level: level as typeof LEVELS[number] })}
          />
          <Select
            aria-label={t("period")}
            size="sm"
            block={false}
            value={query.period}
            options={PERIODS.map((value) => ({ value, label: t(`period_${value}`) }))}
            onValueChange={(period) => setQuery({ ...query, period: period as typeof PERIODS[number] })}
          />
          <Refresh onClick={reload} />
        </>
      }
    >
      <Loaded of={logs} reload={reload}>
        {(entries) =>
          entries.length
            ? (
              <div className="logs">
                {entries.length >= 1000 ? <p className="muted">{t("linesCapped", { count: entries.length })}</p> : null}
                <LogConsole
                  title={t("section_logs")}
                  entries={entries}
                  levels={[...levels]}
                  locale={locale}
                  wrap={entries.length <= 200}
                  timeFormat={query.period === "week" || query.period === "all" ? DAY_AND_TIME : undefined}
                  downloadName={`${app.slug}.log`}
                />
              </div>
            )
            : <EmptyState icon="list-bullet" headingLevel={2} title={t("noLogs")} />}
      </Loaded>
    </Page>
  );
}
