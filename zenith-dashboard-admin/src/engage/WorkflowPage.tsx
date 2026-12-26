/** One process: its steps, and each time it has run. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Badge, Button, ConfirmDialog, DescriptionList, useToast } from "@zuccadev-labs/zuix/zui";
import { useMoment } from "../books/show";
import { dateOf } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { useLinks } from "../ui/links";
import { ListTable } from "../ui/ListTable";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useQuickTask } from "../ui/use-task";
import { OnOff } from "./AutomationsPage";
import { type Flow, flowAtom, flowGoneAtom, flowPath, type FlowRun, flowRunsAtom, flowRunsPageAtom, flowsAtom, mayAtom } from "./data";
import { Gone } from "./show";
import { engageTexts, wordOf } from "./texts";

const TONES = { pending: "info", succeeded: "success", failed: "danger" } as const;

function Runs({ flow }: { flow: Flow }) {
  const t = engageTexts.useText();
  const moment = useMoment();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayAtom);
  const list = useAtomValue(flowRunsAtom);
  const reload = useSetAtom(flowRunsAtom);
  const page = useAtomValue(flowRunsPageAtom);
  const setPage = useSetAtom(flowRunsPageAtom);
  const retry = useQuickTask(async (r: FlowRun) => {
    const after = await zenith.call<FlowRun>(flowPath(flow.name, `/runs/${encodeURIComponent(r.objectId)}/retry`), { method: "POST" });
    toast(told(t, flow.name, after));
    reload();
  });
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
            render: (r) => {
              return (
                <span className="book__about">
                  <Badge tone={TONES[r.status]}>{t(`w_${r.status}`)}</Badge>
                  {r.stoppedAt
                    ? <span className="quiet under">{t("failedAt", { n: r.stoppedAt.step, step: wordOf(t, "f", r.stoppedAt.action) })}</span>
                    : null}
                  {r.error ? <span className="quiet under">{r.error}</span> : null}
                  {r.nextAttemptAt && r.status === "pending" ? <span className="quiet under">{t("retryOn", { date: moment(r.nextAttemptAt) })}</span> : null}
                </span>
              );
            },
          },
          ...(may.automate
            ? [{
              key: "do",
              header: <span className="z-sr-only">{t("actions")}</span>,
              align: "end" as const,
              render: (r: FlowRun) =>
                r.status === "failed"
                  ? <Button size="sm" loading={retry.busy} aria-label={t("tryAgainOf", { date: moment(r.createdAt) })} onClick={() => void retry.start(r)}>{t("tryAgain")}</Button>
                  : null,
            }]
            : []),
        ]}
      />
    </section>
  );
}

const told = (t: ReturnType<typeof engageTexts.useText>, name: string, run: FlowRun) =>
  run.status === "succeeded"
    ? { title: t("ranWell", { name }), intent: "success" as const }
    : run.status === "pending"
    ? { title: t("ranPending", { name }), intent: "warning" as const }
    : { title: t("ranBadly", { name }), intent: "danger" as const };

function One({ flow }: { flow: Flow }) {
  const t = engageTexts.useText();
  const c = texts.useText();
  const moment = useMoment();
  const links = useLinks();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayAtom);
  const reload = useSetAtom(flowAtom);
  const reloadList = useSetAtom(flowsAtom);
  const reloadRuns = useSetAtom(flowRunsAtom);
  const [asking, setAsking] = useState(false);
  const [what, setWhat] = useState<"run" | "off">("run");
  const ask = (w: typeof what) => {
    setWhat(w);
    setAsking(true);
  };
  const { name, trigger } = flow;
  const turn = useQuickTask(async (enabled: boolean) => {
    await zenith.call(flowPath(name), { method: "PUT", body: { enabled } });
    toast({ title: t(enabled ? "nowOn" : "nowOff", { name }), intent: "success" });
    reload();
    reloadList();
  });
  const run = useQuickTask(async () => {
    toast(told(t, name, await zenith.call<FlowRun>(flowPath(name, "/run"), { method: "POST" })));
    reloadRuns();
  });
  return (
    <Screen
      wide
      title={name}
      above={<a className="z-link" {...links.to("workflows")}>{c("workflows")}</a>}
      beside={<OnOff on={flow.enabled} />}
      actions={may.automate
        ? (
          <div className="dash-row">
            {flow.runnable ? <Button variant="primary" icon="play" loading={run.busy} onClick={() => ask("run")}>{t("runNow")}</Button> : null}
            <Button loading={turn.busy} onClick={() => flow.enabled ? ask("off") : void turn.start(true)}>{t(flow.enabled ? "turnOff" : "turnOn")}</Button>
          </div>
        )
        : null}
    >
      <div className="record record--list">
        <div className="record__main">
          <Runs flow={flow} />
        </div>
        <div className="record__side">
          <section className="panel">
            <h2>{t("whatItDoes")}</h2>
            {flow.description ? <p>{flow.description}</p> : null}
            <DescriptionList
              divided
              items={[
                {
                  term: t("starts"),
                  description: trigger.type === "event" && trigger.eventName
                    ? t("t_eventName", { name: trigger.eventName })
                    : t(`t_${trigger.type}`),
                },
                ...(dateOf(flow.nextRunAt) ? [{ term: t("nextRun"), description: moment(flow.nextRunAt) }] : []),
                {
                  term: t("steps"),
                  description: <ol className="plain-list">{flow.steps.map((s, i) => <li key={i}>{wordOf(t, "f", s)}</li>)}</ol>,
                },
              ]}
            />
          </section>
        </div>
      </div>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t(what === "run" ? "runTitle" : "offTitle", { name })}
        description={t(what === "run" ? "runHint" : "offHint")}
        confirmLabel={t(what === "run" ? "runNow" : "turnOff")}
        cancelLabel={c("cancel")}
        onConfirm={() => void (what === "run" ? run.start() : turn.start(false))}
      />
    </Screen>
  );
}

export default function WorkflowPage() {
  const c = texts.useText();
  const flow = useAtomValue(flowAtom);
  const reload = useSetAtom(flowAtom);
  if (useAtomValue(flowGoneAtom)) return <Gone title={c("workflows")} icon="arrows-right-left" to="workflows" />;
  if (!flow.data) return <Screen title={c("workflows")}><Loaded of={flow} reload={reload} rows={6}>{() => null}</Loaded></Screen>;
  return <One key={flow.data.name} flow={flow.data} />;
}
