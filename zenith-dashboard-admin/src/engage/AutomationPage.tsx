/** One automation: what it does, and how it has gone. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Alert, Badge, Button, ConfirmDialog, DescriptionList, useToast } from "@zuccadev-labs/zuix/zui";
import { useMoment } from "../books/show";
import { bookTexts, valueLabel } from "../books/texts";
import { dateOf, useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { useLinks } from "../ui/links";
import { ListTable } from "../ui/ListTable";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useQuickTask } from "../ui/use-task";
import { OnOff, startOf } from "./AutomationsPage";
import { matesAtom, mayAtom, type Rule, ruleAtom, ruleGoneAtom, rulePath, ruleRunsAtom, ruleRunsPageAtom, rulesAtom, type Step } from "./data";
import { RuleForm } from "./RuleForm";
import { Gone } from "./show";
import { engageTexts, fieldName, wordOf } from "./texts";

const TONES = { success: "success", partial: "warning", error: "danger" } as const;

/** "When an opportunity changes. Only if Stage is Won. Then: give Ana the task…" */
function Does({ rule }: { rule: Rule }) {
  const t = engageTexts.useText();
  const b = bookTexts.useText();
  const mates = useAtomValue(matesAtom).data;
  const step = (s: Step): string => {
    const id = s.type === "create_task" ? s.assignTo : s.userId;
    const mate = mates?.find((m) => m.objectId === id)?.username;
    // Whoever does not write them is not told the team, only what is done.
    if (!mates) return `${t(`s_${s.type}`)}: «${s.title}»`;
    return t(s.type === "create_task" ? "taskFor" : "noticeFor", { name: mate ?? t("someoneGone"), title: s.title });
  };
  return (
    <DescriptionList
      divided
      items={[
        { term: t("whenIt"), description: startOf(t, rule) },
        ...(rule.about && rule.conditions?.length
          ? [{
            term: t("onlyIf"),
            description: (
              <ul className="plain-list">
                {rule.conditions.map((c, i) => (
                  <li key={i}>
                    {fieldName(b, rule.about!, c.field)} {t(`op_${c.op}`)} {valueLabel(b, c.value)}
                  </li>
                ))}
              </ul>
            ),
          }]
          : []),
        {
          term: t("then"),
          description: (
            <ol className="plain-list">
              {rule.actions ? rule.actions.map((s, i) => <li key={i}>{step(s)}</li>) : rule.steps.map((s, i) => <li key={i}>{wordOf(t, "s", s)}</li>)}
            </ol>
          ),
        },
      ]}
    />
  );
}

function Runs() {
  const t = engageTexts.useText();
  const moment = useMoment();
  const list = useAtomValue(ruleRunsAtom);
  const reload = useSetAtom(ruleRunsAtom);
  const page = useAtomValue(ruleRunsPageAtom);
  const setPage = useSetAtom(ruleRunsPageAtom);
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>{t("history")}</h2>
      </div>
      <ListTable
        list={list}
        reload={reload}
        rows={3}
        page={page}
        onPage={setPage}
        caption={t("history")}
        rowKey={(r) => r.objectId}
        empty={<p className="quiet">{t("noRuns")}</p>}
        columns={[
          { key: "when", header: t("when"), pinned: "start", render: (r) => <span className="figure">{moment(r.createdAt)}</span> },
          {
            key: "how",
            header: t("how"),
            render: (r) => (
              <span className="book__about">
                <Badge tone={TONES[r.status]}>{t(`r_${r.status}`)}</Badge>
                {r.error ? <span className="quiet under">{r.error}</span> : null}
                {r.nextAttemptAt && r.status !== "success" ? <span className="quiet under">{t("retryOn", { date: moment(r.nextAttemptAt) })}</span> : null}
              </span>
            ),
          },
          { key: "steps", header: t("stepsDone"), align: "end", render: (r) => <span className="figure">{r.actionsRun}</span> },
        ]}
      />
    </section>
  );
}

function One({ rule }: { rule: Rule }) {
  const t = engageTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const moment = useMoment();
  const links = useLinks();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayAtom);
  const reload = useSetAtom(ruleAtom);
  const reloadList = useSetAtom(rulesAtom);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const toggle = useQuickTask(async () => {
    await zenith.call(rulePath(rule.objectId), { method: "PUT", body: { isActive: !rule.isActive } });
    toast({ title: t(rule.isActive ? "nowOff" : "nowOn", { name: rule.name }), intent: "success" });
    reload();
    reloadList();
  });
  const remove = useQuickTask(async () => {
    await zenith.call(rulePath(rule.objectId), { method: "DELETE" });
    toast({ title: t("ruleDeleted"), intent: "success" });
    reloadList();
    links.go("automations", true);
  });
  return (
    <Screen
      wide
      title={rule.name}
      above={<a className="z-link" {...links.to("automations")}>{c("automations")}</a>}
      beside={<OnOff on={rule.isActive} />}
      actions={may.automate
        ? (
          <div className="dash-row">
            <Button loading={toggle.busy} onClick={() => void toggle.start()}>{t(rule.isActive ? "turnOff" : "turnOn")}</Button>
            {rule.editable && may.write ? <Button icon="pencil" onClick={() => setEditing(true)}>{t("edit")}</Button> : null}
            {rule.editable ? <Button icon="trash" onClick={() => setDeleting(true)}>{t("remove")}</Button> : null}
          </div>
        )
        : null}
    >
      <div className="record record--list">
        <div className="record__main">
          {rule.editable ? null : <Alert tone="info" title={t("onServer")}>{t("onServerHint")}</Alert>}
          <section className="panel">
            <h2>{t("whatItDoes")}</h2>
            {rule.description ? <p>{rule.description}</p> : null}
            <Does rule={rule} />
          </section>
          <Runs />
        </div>
        <div className="record__side">
          <section className="panel">
            <h2>{t("details")}</h2>
            <DescriptionList
              divided
              items={[
                { term: t("lastRun"), description: dateOf(rule.lastRunAt) ? moment(rule.lastRunAt) : t("never") },
                { term: t("runs"), description: f.number(rule.runCount) },
              ]}
            />
          </section>
        </div>
      </div>
      {editing
        ? (
          <RuleForm
            rule={rule}
            onClose={() => setEditing(false)}
            onDone={() => {
              setEditing(false);
              reload();
              reloadList();
            }}
          />
        )
        : null}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        intent="danger"
        title={t("deleteRule", { name: rule.name })}
        description={t("deleteRuleHint")}
        confirmLabel={t("remove")}
        cancelLabel={c("cancel")}
        onConfirm={() => void remove.start()}
      />
    </Screen>
  );
}

export default function AutomationPage() {
  const c = texts.useText();
  const rule = useAtomValue(ruleAtom);
  const reload = useSetAtom(ruleAtom);
  if (useAtomValue(ruleGoneAtom)) return <Gone title={c("automations")} icon="bolt" to="automations" />;
  if (!rule.data) return <Screen title={c("automations")}><Loaded of={rule} reload={reload} rows={6}>{() => null}</Loaded></Screen>;
  return <One key={rule.data.objectId} rule={rule.data} />;
}
