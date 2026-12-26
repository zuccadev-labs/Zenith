/** What the app does without anybody waiting for it: at its time, or as soon as it can. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useState } from "react";
import { Badge, Button, ConfirmDialog, DataTable, Field, NativeSelect, useToast } from "@zuccadev-labs/zuix/zui";
import { useMoment } from "../books/show";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { ListTable } from "../ui/ListTable";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useQuickTask } from "../ui/use-task";
import {
  JOB_STATES,
  type JobRun,
  jobRunsAtom,
  jobRunsViewAtom,
  mayOperateAtom,
  queueAtom,
  type QueuedJob,
  queueOnAtom,
  queueViewAtom,
  type Schedule,
  schedulesAtom,
  serverAtom,
  SYSTEM,
} from "./data";
import { operateTexts } from "./texts";

const RUN_TONES = { running: "info", succeeded: "success", failed: "danger" } as const;
const JOB_TONES = { pending: "neutral", running: "info", completed: "success", failed: "danger" } as const;

function Scheduled() {
  const t = operateTexts.useText();
  const c = texts.useText();
  const { locale } = useFormat();
  const moment = useMoment();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayOperateAtom);
  const list = useAtomValue(schedulesAtom);
  const reload = useSetAtom(schedulesAtom);
  const reloadRuns = useSetAtom(jobRunsAtom);
  const [asked, setAsked] = useState<Schedule | null>(null);
  const [asking, setAsking] = useState(false);
  const run = useQuickTask(async (s: Schedule) => {
    await zenith.call(`${SYSTEM}/schedules/${encodeURIComponent(s.objectId!)}/run`, { method: "POST" });
    toast({ title: t("started", { name: s.job }), intent: "success" });
    reloadRuns();
  });
  return (
    <section className="panel">
      <h2>{t("scheduled")}</h2>
      <p className="quiet">{t("scheduledHint")}</p>
      <Loaded of={list} reload={reload} rows={3}>
        {({ results }) =>
          results.length
            ? (
              <div className="book">
                <DataTable
                  framed
                  caption={t("scheduled")}
                  captionHidden
                  locale={locale}
                  rows={results}
                  rowKey={(s) => s.objectId ?? s.job}
                  columns={[
                    {
                      key: "job",
                      header: t("job"),
                      pinned: "start",
                      render: (s) => (
                        <span className="book__name">
                          <span translate="no">{s.job}</span>
                          {s.description ? <span className="quiet under">{s.description}</span> : null}
                        </span>
                      ),
                    },
                    { key: "next", header: t("nextTime"), render: (s) => s.enabled ? <span className="figure">{moment(s.nextRunAt)}</span> : <Badge>{t("paused")}</Badge> },
                    { key: "last", header: t("lastTime"), render: (s) => s.lastRunAt ? <span className="figure">{moment(s.lastRunAt)}</span> : <span className="quiet">{t("never")}</span> },
                    ...(may
                      ? [{
                        key: "do",
                        header: <span className="z-sr-only">{t("actions")}</span>,
                        align: "end" as const,
                        render: (s: Schedule) =>
                          s.runnable
                            ? <Button size="sm" aria-label={t("runNowOf", { name: s.job })} onClick={() => (setAsked(s), setAsking(true))}>{t("runNow")}</Button>
                            : null,
                      }]
                      : []),
                  ]}
                />
              </div>
            )
            : <p>{t("noScheduled")}</p>}
      </Loaded>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("runTitle", { name: asked?.job ?? "" })}
        description={t("runHint")}
        confirmLabel={t("runNow")}
        cancelLabel={c("cancel")}
        onConfirm={() => void (asked && run.start(asked))}
      />
    </section>
  );
}

function Runs() {
  const t = operateTexts.useText();
  const moment = useMoment();
  const [view, setView] = useAtom(jobRunsViewAtom);
  const list = useAtomValue(jobRunsAtom);
  const reload = useSetAtom(jobRunsAtom);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  return (
    <section className="panel">
      <h2>{t("runs")}</h2>
      <div className="filters">
        <Field label={t("status")}>
          <NativeSelect
            name="run-status"
            value={view.status}
            onChange={(e) => setView({ status: e.target.value })}
            options={[{ value: "", label: t("any") }, ...(["running", "succeeded", "failed"] as const).map((s) => ({ value: s, label: t(`s_${s}`) }))]}
          />
        </Field>
      </div>
      <ListTable
        list={list}
        reload={reload}
        rows={3}
        page={view.page}
        onPage={goTo}
        caption={t("runs")}
        rowKey={(r: JobRun) => r.objectId}
        empty={<p>{t("noRuns")}</p>}
        columns={[
          { key: "job", header: t("job"), pinned: "start", render: (r) => <span translate="no">{r.job}</span> },
          { key: "when", header: t("when"), render: (r) => <span className="figure">{moment(r.startedAt)}</span> },
          {
            key: "how",
            header: t("how"),
            render: (r) => (
              <span className="book__about">
                <Badge tone={RUN_TONES[r.status]}>{t(`s_${r.status}`)}</Badge>
                {r.message ? <span className="quiet under">{r.message}</span> : null}
              </span>
            ),
          },
        ]}
      />
    </section>
  );
}

function Queue() {
  const t = operateTexts.useText();
  const c = texts.useText();
  const moment = useMoment();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayOperateAtom);
  const [view, setView] = useAtom(queueViewAtom);
  const list = useAtomValue(queueAtom);
  const reload = useSetAtom(queueAtom);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  const [asked, setAsked] = useState<QueuedJob | null>(null);
  const [asking, setAsking] = useState(false);
  const retry = useQuickTask(async (j: QueuedJob) => {
    await zenith.call(`${SYSTEM}/jobs/${encodeURIComponent(j.jobId)}/retry`, { method: "POST" });
    toast({ title: t("retried"), intent: "success" });
    reload();
  });
  return (
    <section className="panel">
      <h2>{t("queue")}</h2>
      <p className="quiet">{t("queueHint")}</p>
      <div className="filters">
        <Field label={t("status")}>
          <NativeSelect
            name="job-status"
            value={view.status}
            onChange={(e) => setView({ status: e.target.value })}
            options={[{ value: "", label: t("any") }, ...JOB_STATES.map((s) => ({ value: s, label: t(`q_${s}`) }))]}
          />
        </Field>
      </div>
      <ListTable
        list={list}
        reload={reload}
        rows={3}
        page={view.page}
        onPage={goTo}
        caption={t("queue")}
        rowKey={(j) => j.jobId}
        empty={<p>{t("noQueue")}</p>}
        columns={[
          { key: "job", header: t("job"), pinned: "start", render: (j) => <span translate="no">{j.type}</span> },
          { key: "when", header: t("when"), render: (j) => <span className="figure">{moment(j.createdAt)}</span> },
          {
            key: "how",
            header: t("how"),
            render: (j) => (
              <span className="book__about">
                <Badge tone={JOB_TONES[j.status]}>{t(`q_${j.status}`)}</Badge>
                {j.error && j.status !== "completed" ? <span className="quiet under">{j.error}</span> : null}
                {j.attempts ? <span className="quiet under">{t("attempts", { n: j.attempts, max: j.maxAttempts })}</span> : null}
                {j.attempts && j.status === "pending" ? <span className="quiet under">{t("nextTry", { date: moment(j.nextAttemptAt) })}</span> : null}
              </span>
            ),
          },
          ...(may
            ? [{
              key: "do",
              header: <span className="z-sr-only">{t("actions")}</span>,
              align: "end" as const,
              render: (j: QueuedJob) =>
                j.status === "failed"
                  ? (
                    <Button size="sm" aria-label={t("tryAgainOf", { name: j.type, date: moment(j.createdAt) })} onClick={() => (setAsked(j), setAsking(true))}>
                      {t("tryAgain")}
                    </Button>
                  )
                  : null,
            }]
            : []),
        ]}
      />
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("retryTitle", { name: asked?.type ?? "" })}
        description={t("retryHint")}
        confirmLabel={t("tryAgain")}
        cancelLabel={c("cancel")}
        onConfirm={() => void (asked && retry.start(asked))}
      />
    </section>
  );
}

export default function BackgroundPage() {
  const t = operateTexts.useText();
  const c = texts.useText();
  const queueOn = useAtomValue(queueOnAtom);
  const reloads = [useSetAtom(schedulesAtom), useSetAtom(jobRunsAtom), useSetAtom(queueAtom), useSetAtom(serverAtom)];
  return (
    <Screen wide title={c("background")} actions={<Button icon="arrow-path" onClick={() => reloads.forEach((r) => r())}>{t("refresh")}</Button>}>
      <div className="stack">
        {queueOn ? <Queue /> : null}
        <Scheduled />
        <Runs />
      </div>
    </Screen>
  );
}
