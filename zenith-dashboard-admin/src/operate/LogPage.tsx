/** What the server writes as it works: newest first, by pages. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback } from "react";
import { Alert, Badge, Button, DateInput, EmptyState, Field, NativeSelect } from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { ListTable } from "../ui/ListTable";
import { Screen } from "../ui/Screen";
import { Search } from "../ui/Search";
import { type Level, LEVELS, logAtom, logViewAtom, NO_LOG_FILTERS } from "./data";
import { operateTexts } from "./texts";

const TONES = { error: "danger", warn: "warning", info: "info", debug: "neutral" } as const;

export default function LogPage() {
  const t = operateTexts.useText();
  const c = texts.useText();
  const { locale } = useFormat();
  const [view, setView] = useAtom(logViewAtom);
  const list = useAtomValue(logAtom);
  const reload = useSetAtom(logAtom);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  // To the second: two lines of the same minute are told apart.
  const moment = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" });
  const filtered = !!(view.q || view.since || view.until || view.level !== NO_LOG_FILTERS.level);
  const badDates = !!(view.since && view.until && view.until < view.since);
  const clear = () => setView(NO_LOG_FILTERS);
  return (
    <Screen wide title={c("serverLog")} actions={<Button icon="arrow-path" loading={list.status === "loading"} onClick={() => reload()}>{t("refresh")}</Button>}>
      <div className="stack">
        <p className="quiet">{t("logHint")}</p>
        {list.data && !list.data.stored ? <Alert tone="info" title={t("notStored")}>{t("notStoredHint")}</Alert> : null}
        <search className="filters filters--stacked">
          <Search value={view.q} label={t("searchLog")} onChange={(q) => setView({ q })} />
          <Field label={t("level")}>
            <NativeSelect
              name="level"
              value={view.level}
              onChange={(e) => setView({ level: e.target.value as Level })}
              options={LEVELS.map((l) => ({ value: l, label: t(`l_${l}`) }))}
            />
          </Field>
          <Field label={t("from")}>
            <DateInput type="datetime-local" name="since" value={view.since} onChange={(e) => setView({ since: e.target.value })} />
          </Field>
          <Field label={t("to")} error={badDates ? t("badDates") : undefined}>
            <DateInput type="datetime-local" name="until" value={view.until} onChange={(e) => setView({ until: e.target.value })} />
          </Field>
          {filtered ? <Button variant="ghost" onClick={clear}>{t("clearFilters")}</Button> : null}
        </search>
        <ListTable
          list={list}
          reload={reload}
          page={view.page}
          onPage={goTo}
          caption={c("serverLog")}
          rowKey={(l) => l.id}
          empty={
            <EmptyState
              icon={filtered ? "magnifying-glass" : "check-circle"}
              headingLevel={2}
              title={t("noLines")}
              description={t("noLinesHint")}
              action={filtered ? <Button onClick={clear}>{t("clearFilters")}</Button> : undefined}
            />
          }
          columns={[
            {
              // One column: on a phone, what it says would be out of sight.
              key: "message",
              header: t("message"),
              render: (l) => (
                <span className="log-entry">
                  <span className="log-entry__head">
                    <Badge tone={TONES[l.level]}>{t(`t_${l.level}`)}</Badge>
                    <time className="figure quiet" dateTime={l.timestamp}>{moment.format(new Date(l.timestamp))}</time>
                  </span>
                  <span className="log-line" translate="no">{l.service ? `${l.service}: ` : ""}{l.message}</span>
                </span>
              ),
            },
          ]}
        />
      </div>
    </Screen>
  );
}
