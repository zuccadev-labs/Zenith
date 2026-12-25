import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { useNavigate, useParams } from "react-router";
import { Badge, Button, DataTable, EmptyState, Menu, type MenuEntry, IconButton, useToast } from "@zuccadev-labs/zuix/zui";
import { coreTexts, describeError } from "@core/i18n/core";
import {
  canWriteAtom,
  dialogAtom,
  functionsAtom,
  hooksAtom,
  jobNamesAtom,
  type JobRun,
  jobRunsAtom,
  operatorAtom,
  type Schedule,
  schedulesAtom,
  serverFeaturesAtom,
} from "../../state";
import { tools, type ToolsKey } from "../../i18n/tools";
import { useSlug } from "../../ui/navigation";
import { Loaded, Page, Refresh } from "../../ui/Page";
import { useDates } from "./format";

type Tab = "functions" | "hooks" | "schedules" | "runs";

export default function Cloud() {
  const t = tools.useText();
  const slug = useSlug();
  const navigate = useNavigate();
  const { tab = "functions" } = useParams();
  const features = useAtomValue(serverFeaturesAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const store = useStore();
  const open = useSetAtom(dialogAtom);
  const tabs: Tab[] = [
    "functions",
    ...(features.hooks?.read ? ["hooks" as const] : []),
    ...(features.cloudCode?.jobs ? ["schedules" as const, "runs" as const] : []),
  ];
  const refresh = () => {
    if (tab === "functions") store.set(functionsAtom);
    else if (tab === "hooks") store.set(hooksAtom);
    else if (tab === "schedules") {
      store.set(schedulesAtom);
      store.set(jobNamesAtom);
    } else store.set(jobRunsAtom);
  };
  return (
    <Page
      title={t("section_cloud")}
      tabs={tabs.map((value) => ({ value, label: t(value) }))}
      tab={tab as Tab}
      onTab={(next) => navigate(`/apps/${encodeURIComponent(slug)}/cloud/${next}`)}
      actions={
        <>
          <Refresh onClick={refresh} />
          {canWrite && tab === "hooks"
            ? <Button variant="primary" icon="plus" onClick={() => open({ kind: "hook" })}>{t("newHook")}</Button>
            : null}
          {canWrite && (tab === "schedules" || tab === "runs") ? <JobActions /> : null}
        </>
      }
    >
      {tab === "hooks" ? <Hooks /> : tab === "schedules" ? <Schedules /> : tab === "runs" ? <Runs /> : <Functions />}
    </Page>
  );
}

function JobActions() {
  const t = tools.useText();
  const open = useSetAtom(dialogAtom);
  if (!useAtomValue(jobNamesAtom).data?.length) return null;
  return (
    <>
      <Button icon="play" onClick={() => open({ kind: "runJob" })}>{t("runJob")}</Button>
      <Button variant="primary" icon="plus" onClick={() => open({ kind: "schedule" })}>{t("newSchedule")}</Button>
    </>
  );
}

function Functions() {
  const t = tools.useText();
  const [functions, reload] = useAtom(functionsAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const open = useSetAtom(dialogAtom);
  return (
    <Loaded of={functions} reload={reload}>
      {(names) =>
        names.length
          ? (
            <ul className="plain">
              {names.map((name) => (
                <li key={name}>
                  <code translate="no">{name}</code>
                  {canWrite
                    ? (
                      <Button size="sm" icon="play" aria-label={t("runFunction", { name })} onClick={() => open({ kind: "runFunction", name })}>
                        {t("run")}
                      </Button>
                    )
                    : null}
                </li>
              ))}
            </ul>
          )
          : <EmptyState icon="bolt" headingLevel={2} title={t("noFunctions")} description={t("noFunctionsHint")} />}
    </Loaded>
  );
}

function RowMenu({ name, items }: { name: string; items: MenuEntry[] }) {
  const t = tools.useText();
  const label = t("actionsOf", { name });
  return <Menu label={label} items={items} trigger={<IconButton className="browser__more" size="sm" icon="ellipsis-horizontal" label={label} />} />;
}

function Hooks() {
  const t = tools.useText();
  const [hooks, reload] = useAtom(hooksAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const open = useSetAtom(dialogAtom);
  return (
    <Loaded of={hooks} reload={reload}>
      {(rows) =>
        rows.length
          ? (
            <DataTable
              caption={t("hooks")}
              captionHidden
              rows={rows}
              rowKey={hookName}
              columns={[
                { key: "name", header: t("hookFor"), render: (h) => <code translate="no">{hookName(h)}</code> },
                { key: "url", header: t("url"), render: (h) => <span className="wrap" translate="no">{h.url}</span> },
                ...(canWrite
                  ? [{
                    key: "menu",
                    header: "",
                    align: "end" as const,
                    render: (h: (typeof rows)[number]) => (
                      <RowMenu
                        name={hookName(h)}
                        items={[
                          { type: "item", id: "edit", label: t("edit"), icon: "pencil", onSelect: () => open({ kind: "hook", hook: h }) },
                          { type: "item", id: "delete", label: t("remove"), icon: "trash", danger: true, onSelect: () => open({ kind: "deleteHook", hook: h }) },
                        ]}
                      />
                    ),
                  }]
                  : []),
              ]}
            />
          )
          : <EmptyState icon="link" headingLevel={2} title={t("noHooks")} description={t("noHooksHint")} />}
    </Loaded>
  );
}

export const hookName = (h: { functionName?: string; className?: string; triggerName?: string }): string =>
  h.functionName ?? `${h.className}.${h.triggerName}`;

function whenText(s: Schedule, t: ReturnType<typeof tools.useText>, date: (iso?: string | null) => string): string {
  if (s.cron) return s.timezone ? `${s.cron} (${s.timezone})` : s.cron;
  if (s.every) return s.every;
  if (s.repeatMinutes) return t("everyMinutes", { count: s.repeatMinutes });
  return `${t("onceAt")}, ${date(s.at ?? s.startAfter)}`;
}

function Schedules() {
  const t = tools.useText();
  const c = coreTexts.useText();
  const { toast } = useToast();
  const { date } = useDates();
  const store = useStore();
  const [schedules, reload] = useAtom(schedulesAtom);
  const names = useAtomValue(jobNamesAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const open = useSetAtom(dialogAtom);
  const act = async (route: string, method: string, body: unknown, done?: string) => {
    try {
      await store.get(operatorAtom)!.call(route, { method, body });
      if (done) toast({ title: done, intent: "success" });
      store.set(schedulesAtom);
      store.set(jobRunsAtom);
    } catch (e) {
      toast({ title: describeError(e, c), intent: "danger" });
    }
  };
  const menu = (s: Schedule): MenuEntry[] => [
    { type: "item", id: "run", label: t("runNow"), icon: "play", onSelect: () => void act(`/cloud_code/jobs/${s.objectId}/run`, "POST", {}, t("jobStarted", { name: s.jobName })) },
    { type: "item", id: "edit", label: t("edit"), icon: "pencil", onSelect: () => open({ kind: "schedule", schedule: s }) },
    {
      type: "item",
      id: "pause",
      label: t(s.enabled === false ? "resume" : "pause"),
      icon: s.enabled === false ? "play" : "pause",
      onSelect: () => void act(`/cloud_code/jobs/${s.objectId}`, "PUT", { job_schedule: { enabled: s.enabled === false } }),
    },
    { type: "separator" },
    { type: "item", id: "delete", label: t("remove"), icon: "trash", danger: true, onSelect: () => open({ kind: "deleteSchedule", schedule: s }) },
  ];
  return (
    <Loaded of={schedules} reload={reload}>
      {(rows) =>
        rows.length
          ? (
            <DataTable
              caption={t("schedules")}
              captionHidden
              rows={rows}
              rowKey={(s, i) => s.objectId ?? s.schedule ?? i}
              columns={[
                {
                  key: "job",
                  header: t("job"),
                  render: (s) => (
                    <span className="stack">
                      <code translate="no">{s.jobName}</code>
                      {s.description ? <span className="muted">{s.description}</span> : null}
                      {s.lastError ? <span className="bad">{s.lastError}</span> : null}
                    </span>
                  ),
                },
                { key: "when", header: t("when"), render: (s) => whenText(s, t, date) },
                { key: "next", header: t("nextRun"), render: (s) => s.enabled === false ? <Badge>{t("paused")}</Badge> : date(s.nextRunAt) },
                { key: "last", header: t("lastRun"), render: (s) => date(s.lastRunAt) },
                { key: "source", header: t("source"), render: (s) => t(s.source === "code" ? "source_code" : "source_api") },
                ...(canWrite
                  ? [{
                    key: "menu",
                    header: "",
                    align: "end" as const,
                    // What the code declares changes in the code.
                    render: (s: Schedule) => s.source === "code" ? null : <RowMenu name={s.jobName} items={menu(s)} />,
                  }]
                  : []),
              ]}
            />
          )
          : names.data?.length === 0
          ? <EmptyState icon="clock" headingLevel={2} title={t("noJobs")} description={t("noJobsHint")} />
          : <EmptyState icon="clock" headingLevel={2} title={t("noSchedules")} description={t("noSchedulesHint")} />}
    </Loaded>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const t = tools.useText();
  const tone = status === "succeeded" ? "success" : status === "failed" ? "danger" : status === "running" ? "info" : "neutral";
  const known = ["running", "succeeded", "failed", "scheduled", "pending"].includes(status);
  return <Badge tone={tone}>{known ? t(`status_${status}` as ToolsKey) : status}</Badge>;
}

function Runs() {
  const t = tools.useText();
  const { date, took } = useDates();
  const [runs, reload] = useAtom(jobRunsAtom);
  return (
    <Loaded of={runs} reload={reload}>
      {(rows) =>
        rows.length
          ? (
            <DataTable<JobRun>
              caption={t("runs")}
              captionHidden
              rows={rows}
              rowKey={(r) => r.objectId}
              columns={[
                { key: "job", header: t("job"), render: (r) => <code translate="no">{r.jobName}</code> },
                { key: "status", header: t("status"), render: (r) => <StatusBadge status={r.status} /> },
                { key: "message", header: t("message"), render: (r) => <span className="wrap">{r.message}</span> },
                { key: "started", header: t("started"), render: (r) => date(r.startedAt) },
                { key: "took", header: t("duration"), align: "end", render: (r) => took(r.startedAt, r.finishedAt) },
              ]}
            />
          )
          : <EmptyState icon="clock" headingLevel={2} title={t("noRuns")} />}
    </Loaded>
  );
}
