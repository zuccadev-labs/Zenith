import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { useNavigate, useParams } from "react-router";
import { Badge, Button, CodeViewer, DataTable, EmptyState, Field, Select, Menu, type MenuEntry, IconButton, useToast } from "@zuccadev-labs/zuix/zui";
import { coreTexts, describeError } from "@core/i18n/core";
import {
  canWriteAtom,
  dialogAtom,
  cloudAtom,
  type CloudFunction,
  cloudFileAtom,
  cloudFilesAtom,
  cloudSourceAtom,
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

type Tab = "functions" | "code" | "hooks" | "schedules" | "runs";

export default function Cloud() {
  const t = tools.useText();
  const slug = useSlug();
  const navigate = useNavigate();
  const { tab = "functions" } = useParams();
  const features = useAtomValue(serverFeaturesAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const store = useStore();
  const open = useSetAtom(dialogAtom);
  const listing = useAtomValue(cloudAtom).data;
  const tabs: Tab[] = [
    "functions",
    ...(listing?.source ? ["code" as const] : []),
    ...(features.hooks?.read ? ["hooks" as const] : []),
    ...(features.cloudCode?.jobs ? ["schedules" as const, "runs" as const] : []),
  ];
  const refresh = () => {
    if (tab === "functions" || tab === "code") {
      store.set(cloudAtom);
      if (tab === "code" && canWrite && listing?.source?.available) store.set(cloudFilesAtom);
    }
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
      {tab === "code" ? <Code /> : tab === "hooks" ? <Hooks /> : tab === "schedules" ? <Schedules /> : tab === "runs" ? <Runs /> : <Functions />}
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
  const [functions, reload] = useAtom(cloudAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const open = useSetAtom(dialogAtom);
  return (
    <Loaded of={functions} reload={reload}>
      {({ functions: rows }) =>
        rows.length
          ? (
            <ul className="plain">
              {rows.map((f) => (
                <li key={f.name}>
                  <Signature of={f} />
                  {canWrite
                    ? (
                      <Button size="sm" icon="play" aria-label={t("runFunction", { name: f.name })} onClick={() => open({ kind: "runFunction", name: f.name })}>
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

function Signature({ of: f }: { of: CloudFunction }) {
  const t = tools.useText();
  return (
    <span className="stack">
      <code translate="no">{f.name}({(f.params ?? []).map((p) => `${p.name}${p.required ? "" : "?"}${p.type ? `: ${p.type}` : ""}`).join(", ")})</code>
      {f.access
        ? (
          <span className="muted">
            {[t(`access_${f.access}`), f.roles?.length ? t("onlyRoles", { roles: f.roles.join(", ") }) : ""].filter(Boolean).join(". ")}
          </span>
        )
        : null}
    </span>
  );
}

/** What the code registers besides functions and jobs, and the code itself when Zenith lets it be read. */
function Code() {
  const t = tools.useText();
  const [listing, reload] = useAtom(cloudAtom);
  const canWrite = useAtomValue(canWriteAtom);
  return (
    <Loaded of={listing} reload={reload}>
      {({ triggers = [], routes = [], source }) => (
        <div className="code-tab">
          {triggers.length
            ? (
              <section>
                <h2>{t("codeTriggers")}</h2>
                <ul className="plain">
                  {triggers.map((x) => (
                    <li key={`${x.className}.${x.type}`}><code translate="no">{x.className ? `${x.className}.${x.type}` : x.type}</code></li>
                  ))}
                </ul>
              </section>
            )
            : null}
          {routes.length
            ? (
              <section>
                <h2>{t("codeRoutes")}</h2>
                <ul className="plain">
                  {routes.map((r) => (
                    <li key={`${r.method} ${r.path}`}>
                      <code translate="no">{r.method} {r.path}</code>
                      {r.access ? <span className="muted">{t(`access_${r.access}` as ToolsKey)}</span> : null}
                    </li>
                  ))}
                </ul>
              </section>
            )
            : null}
          {triggers.length || routes.length ? null : <p className="muted">{t("codeEmpty")}</p>}
          <section>
            <h2>{t("codeSource")}</h2>
            {!source?.available
              ? <p className="muted">{t(`source_${source?.reason ?? "not-found"}` as ToolsKey)}</p>
              : canWrite
              ? <Source />
              : <p className="muted">{t("source_readOnly")}</p>}
          </section>
        </div>
      )}
    </Loaded>
  );
}

function Source() {
  const t = tools.useText();
  const [files, reloadFiles] = useAtom(cloudFilesAtom);
  const [path, choose] = useAtom(cloudFileAtom);
  const [source, reload] = useAtom(cloudSourceAtom);
  return (
    <Loaded of={files} reload={reloadFiles}>
      {(all) => (
        <div className="stack stack--wide">
          <Field label={t("file")}>
            <Select value={path ?? ""} options={all.map((f) => ({ value: f.path, label: f.path }))} onValueChange={choose} />
          </Field>
          <Loaded of={source} reload={reload}>
            {(file) => <CodeViewer code={file.content} title={file.path} language="ts" maxHeight="60vh" labels={{ copy: t("copy"), copied: t("copied") }} />}
          </Loaded>
        </div>
      )}
    </Loaded>
  );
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
