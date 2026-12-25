/** What the dashboard does on its own when something happens in the business. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useState } from "react";
import { Badge, Button, EmptyState, Field, NativeSelect } from "@zuccadev-labs/zuix/zui";
import { useMoment } from "../books/show";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { useLinks } from "../ui/links";
import { ListTable } from "../ui/ListTable";
import { Screen } from "../ui/Screen";
import { Search } from "../ui/Search";
import { mayAtom, type Rule, rulesAtom, rulesViewAtom } from "./data";
import { RuleForm } from "./RuleForm";
import { type EngageText, engageTexts } from "./texts";

export const startOf = (t: EngageText, r: Rule): string => r.about && r.when ? t(`is_${r.about}_${r.when}`) : t("otherEvent", { event: r.event ?? "" });
export function OnOff({ on }: { on: boolean }) {
  const t = engageTexts.useText();
  return <Badge tone={on ? "success" : "neutral"}>{t(on ? "on" : "off")}</Badge>;
}

export default function AutomationsPage() {
  const t = engageTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const moment = useMoment();
  const links = useLinks();
  const may = useAtomValue(mayAtom);
  const [view, setView] = useAtom(rulesViewAtom);
  const list = useAtomValue(rulesAtom);
  const reload = useSetAtom(rulesAtom);
  const [creating, setCreating] = useState(false);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  const filtered = !!(view.q || view.active);
  const create = may.write ? <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>{t("newRule")}</Button> : undefined;
  return (
    <Screen wide title={c("automations")} actions={create}>
      <div className="stack">
        {may.automate && !may.write ? <p className="quiet">{t("needsCrm")}</p> : null}
        <search className="filters">
          <Search value={view.q} label={t("searchRules")} onChange={(q) => setView({ q })} />
          <Field label={t("status")}>
            <NativeSelect
              name="active"
              value={view.active}
              onChange={(e) => setView({ active: e.target.value })}
              options={[{ value: "", label: t("any") }, { value: "1", label: t("on") }, { value: "0", label: t("off") }]}
            />
          </Field>
        </search>
        <ListTable
          list={list}
          reload={reload}
          page={view.page}
          onPage={goTo}
          caption={c("automations")}
          rowKey={(r) => r.objectId}
          empty={
            <EmptyState
              icon={filtered ? "magnifying-glass" : "bolt"}
              headingLevel={2}
              title={t(filtered ? "noMatches" : "noRules")}
              description={t(filtered ? "noMatchesHint" : "noRulesHint")}
              action={filtered ? <Button onClick={() => setView({ q: "", active: "" })}>{t("clearFilters")}</Button> : undefined}
            />
          }
          columns={[
            {
              key: "name",
              header: t("name"),
              pinned: "start",
              render: (r) => (
                <span className="book__name">
                  <a className="z-link" {...links.to(`automations/${encodeURIComponent(r.objectId)}`)}>{r.name}</a>
                  <span className="quiet under">{t("whenIt")} {startOf(t, r)}</span>
                </span>
              ),
            },
            { key: "status", header: t("status"), render: (r) => <OnOff on={r.isActive} /> },
            {
              key: "last",
              header: t("lastRun"),
              render: (r) => r.lastRunAt
                ? <span className="figure">{moment(r.lastRunAt)}</span>
                : <span className="quiet">{t("never")}</span>,
            },
            { key: "runs", header: t("runs"), align: "end", render: (r) => <span className="figure">{f.number(r.runCount)}</span> },
          ]}
        />
      </div>
      {creating ? <RuleForm onClose={() => setCreating(false)} onDone={() => (setCreating(false), reload())} /> : null}
    </Screen>
  );
}
