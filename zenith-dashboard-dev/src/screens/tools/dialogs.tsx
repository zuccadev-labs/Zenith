import { atom, useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { useEffect, useState } from "react";
import { Alert, Button, Checkbox, CodeBlock, Field, Input, Modal, Select, Textarea, useToast } from "@zuccadev-labs/zuix/zui";
import { FIELD_NAME, FIELD_TYPES, type FieldType } from "@core/parse/types";
import { toText } from "@core/parse/values";
import { resourceAtom } from "@core/state/resource";
import { useAction } from "@core/ui/use-action";
import {
  appAtom,
  audiencesAtom,
  canWriteAtom,
  classNamesAtom,
  configAtom,
  configField,
  type Dialog,
  dialogAtom,
  HOOK_TRIGGERS,
  hooksAtom,
  jobNamesAtom,
  jobRunsAtom,
  operatorAtom,
  readHistory,
  remember,
  schedulesAtom,
} from "../../state";
import { tools } from "../../i18n/tools";
import { FormModal } from "../browser/dialogs/FormModal";
import { localInput } from "../browser/editors/dates";
import { type Draft, ValueEditor } from "../browser/editors/ValueEditor";
import { Loaded } from "../../ui/Page";
import { hookName } from "./Cloud";
import { readObject, useDates } from "./format";

type Of<K extends Dialog["kind"]> = Extract<Dialog, { kind: K }>;
const zenithOf = (store: ReturnType<typeof useStore>) => store.get(operatorAtom)!;

/** Asks before deleting, deletes and reloads the list it was in. */
function DeleteDialog({ title, description, run }: { title: string; description: string; run: () => Promise<unknown> }) {
  const t = tools.useText();
  const close = useSetAtom(dialogAtom);
  const remove = useAction(async () => {
    await run();
    close(null);
  });
  return (
    <FormModal size="sm" danger title={title} description={description} action={t("remove")} busy={remove.busy} error={remove.error} onSubmit={() => void remove.start()} />
  );
}

function Params({ value, onChange, autoFocus }: { value: string; onChange: (text: string) => void; autoFocus?: boolean }) {
  const t = tools.useText();
  return (
    <Field label={t("params")} hint={t("optional")} error={readObject(value) ? undefined : t("jsonInvalid")}>
      <Textarea mono spellCheck={false} autoFocus={autoFocus} rows={3} autoRows maxRows={16} placeholder="{}" value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

export function RunFunctionDialog({ dialog: { name } }: { dialog: Of<"runFunction"> }) {
  const t = tools.useText();
  const store = useStore();
  const [params, setParams] = useState("");
  const [result, setResult] = useState<string>();
  const run = useAction(async () => {
    setResult(undefined);
    const answer = await zenithOf(store).call<{ result?: unknown }>(`/functions/${encodeURIComponent(name)}`, {
      method: "POST",
      body: readObject(params),
    });
    setResult(JSON.stringify(answer.result, null, 2) ?? "undefined");
  });
  return (
    <FormModal
      title={t("runFunction", { name })}
      description={t("runFunctionHint")}
      action={t("run")}
      busy={run.busy}
      error={run.error}
      disabled={!readObject(params)}
      onSubmit={() => void run.start()}
    >
      <Params autoFocus value={params} onChange={setParams} />
      {result === undefined ? null : <div role="status"><CodeBlock title={t("result")} label={t("result")} copyLabel={t("copy")} copiedLabel={t("copied")} code={result} wrap maxHeight="20rem" /></div>}
    </FormModal>
  );
}

function JobSelect({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  const t = tools.useText();
  const names = useAtomValue(jobNamesAtom).data ?? [];
  return (
    <Field label={t("job")}>
      <Select value={value} options={names.map((n) => ({ value: n, label: n }))} onValueChange={onChange} />
    </Field>
  );
}

export function RunJobDialog({ dialog }: { dialog: Of<"runJob"> }) {
  const t = tools.useText();
  const { toast } = useToast();
  const store = useStore();
  const names = useAtomValue(jobNamesAtom).data ?? [];
  const [name, setName] = useState(dialog.name ?? names[0] ?? "");
  const [params, setParams] = useState("");
  const run = useAction(async () => {
    await zenithOf(store).call(`/jobs/${encodeURIComponent(name)}`, { method: "POST", body: readObject(params) });
    toast({ title: t("jobStarted", { name }), intent: "success" });
    store.set(jobRunsAtom);
    store.set(dialogAtom, null);
  });
  return (
    <FormModal title={t("runJob")} action={t("runNow")} busy={run.busy} error={run.error} disabled={!name || !readObject(params)} onSubmit={() => void run.start()}>
      <JobSelect value={name} onChange={setName} />
      <Params value={params} onChange={setParams} />
    </FormModal>
  );
}

export function HookDialog({ dialog: { hook } }: { dialog: Of<"hook"> }) {
  const t = tools.useText();
  const store = useStore();
  const classes = useAtomValue(classNamesAtom);
  const [kind, setKind] = useState(hook?.triggerName ? "trigger" : "function");
  const [name, setName] = useState(hook?.functionName ?? "");
  const [className, setClassName] = useState(hook?.className ?? "");
  const [trigger, setTrigger] = useState(hook?.triggerName ?? HOOK_TRIGGERS[0]!);
  const [url, setUrl] = useState(hook?.url ?? "");
  const base = kind === "function" ? "/hooks/functions" : "/hooks/triggers";
  const target = kind === "function" ? { functionName: name.trim() } : { className, triggerName: trigger };
  const save = useAction(async () => {
    const zenith = zenithOf(store);
    if (hook) await zenith.call(hookPath(hook), { method: "PUT", body: { url: url.trim() } });
    else await zenith.call(base, { method: "POST", body: { ...target, url: url.trim() } });
    store.set(hooksAtom);
    store.set(dialogAtom, null);
  });
  return (
    <FormModal
      title={hook ? t("editHook") : t("newHook")}
      description={hook ? hookName(hook) : undefined}
      action={hook ? t("save") : t("createHook")}
      busy={save.busy}
      error={save.error}
      disabled={!url.trim() || (!hook && (kind === "function" ? !name.trim() : !className))}
      onSubmit={() => void save.start()}
    >
      {hook ? null : (
        <>
          <Field label={t("hookFor")}>
            <Select
              value={kind}
              options={[{ value: "function", label: t("hookFunction") }, { value: "trigger", label: t("hookTrigger") }]}
              onValueChange={setKind}
            />
          </Field>
          {kind === "function"
            ? (
              <Field label={t("functionName")}>
                <Input mono spellCheck={false} autoCapitalize="none" value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
            )
            : (
              <>
                <Field label={t("className")}>
                  <Select value={className} options={classes.map((n) => ({ value: n, label: n }))} onValueChange={setClassName} />
                </Field>
                <Field label={t("trigger")}>
                  <Select value={trigger} options={HOOK_TRIGGERS.map((n) => ({ value: n, label: n }))} onValueChange={setTrigger} />
                </Field>
              </>
            )}
        </>
      )}
      <Field label={t("url")} hint={t("urlHint")}>
        <Input type="url" mono spellCheck={false} placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
      </Field>
    </FormModal>
  );
}

const hookPath = (h: Of<"deleteHook">["hook"]): string =>
  h.functionName
    ? `/hooks/functions/${encodeURIComponent(h.functionName)}`
    : `/hooks/triggers/${encodeURIComponent(h.className!)}/${h.triggerName}`;

export function DeleteHookDialog({ dialog: { hook } }: { dialog: Of<"deleteHook"> }) {
  const t = tools.useText();
  const store = useStore();
  return (
    <DeleteDialog
      title={t("deleteHook", { name: hookName(hook) })}
      description={t("deleteHookHint")}
      run={async () => {
        await zenithOf(store).call(hookPath(hook), { method: "PUT", body: { __op: "Delete" } });
        store.set(hooksAtom);
      }}
    />
  );
}

type Repeat = "once" | "every" | "cron";
const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function ScheduleDialog({ dialog: { schedule } }: { dialog: Of<"schedule"> }) {
  const t = tools.useText();
  const store = useStore();
  const names = useAtomValue(jobNamesAtom).data ?? [];
  const [job, setJob] = useState(schedule?.jobName ?? names[0] ?? "");
  const [repeat, setRepeat] = useState<Repeat>(schedule?.cron ? "cron" : schedule?.repeatMinutes ? "every" : schedule ? "once" : "cron");
  const [minutes, setMinutes] = useState(String(schedule?.repeatMinutes || 60));
  const [cron, setCron] = useState(schedule?.cron ?? "0 9 * * *");
  const [timezone, setTimezone] = useState(schedule?.timezone ?? HERE);
  const [start, setStart] = useState(schedule?.startAfter ? localInput(schedule.startAfter) : "");
  const [description, setDescription] = useState(schedule?.description ?? "");
  const [params, setParams] = useState(schedule?.params && schedule.params !== "{}" ? schedule.params : "");
  const every = Number(minutes);
  const okay = !!job && !!readObject(params) &&
    (repeat !== "every" || (Number.isInteger(every) && every >= 1 && every <= 10080)) &&
    (repeat !== "cron" || cron.trim().split(/\s+/).length === 5);
  const save = useAction(async () => {
    const job_schedule = {
      jobName: job,
      description: description.trim(),
      params: JSON.stringify(readObject(params)),
      ...(start ? { startAfter: new Date(start).toISOString() } : {}),
      ...(repeat === "cron"
        ? { cron: cron.trim(), timezone: timezone.trim() || "UTC" }
        : { cron: null, timezone: null, repeatMinutes: repeat === "every" ? every : 0 }),
    };
    if (!schedule && repeat !== "cron") {
      delete (job_schedule as Record<string, unknown>).cron;
      delete (job_schedule as Record<string, unknown>).timezone;
    }
    await zenithOf(store).call(schedule ? `/cloud_code/jobs/${schedule.objectId}` : "/cloud_code/jobs", {
      method: schedule ? "PUT" : "POST",
      body: { job_schedule },
    });
    store.set(schedulesAtom);
    store.set(dialogAtom, null);
  });
  return (
    <FormModal
      title={t(schedule ? "editSchedule" : "newSchedule")}
      action={t(schedule ? "save" : "createSchedule")}
      busy={save.busy}
      error={save.error}
      disabled={!okay}
      onSubmit={() => void save.start()}
    >
      <JobSelect value={job} onChange={setJob} />
      <Field label={t("when")}>
        <Select
          value={repeat}
          options={[
            { value: "cron", label: t("repeatCron") },
            { value: "every", label: t("repeatEvery") },
            { value: "once", label: t("repeatOnce") },
          ]}
          onValueChange={(v) => setRepeat(v as Repeat)}
        />
      </Field>
      {repeat === "every"
        ? (
          <Field label={t("minutes")} hint={t("minutesHint")}>
            <Input inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
          </Field>
        )
        : repeat === "cron"
        ? (
          <>
            <Field label={t("cron")} hint={t("cronHint")}>
              <Input mono spellCheck={false} value={cron} onChange={(e) => setCron(e.target.value)} />
            </Field>
            <Field label={t("timezone")}>
              <Input spellCheck={false} value={timezone} onChange={(e) => setTimezone(e.target.value)} />
            </Field>
          </>
        )
        : null}
      <Field label={t("startAfter")} hint={t("startAfterHint")}>
        <Input type="datetime-local" step={1} value={start} onChange={(e) => setStart(e.target.value)} />
      </Field>
      <Field label={t("description")} hint={t("optional")}>
        <Input value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Params value={params} onChange={setParams} />
    </FormModal>
  );
}

export function DeleteScheduleDialog({ dialog: { schedule } }: { dialog: Of<"deleteSchedule"> }) {
  const t = tools.useText();
  const store = useStore();
  return (
    <DeleteDialog
      title={t("deleteSchedule", { name: schedule.jobName })}
      description={t("deleteScheduleHint")}
      run={async () => {
        await zenithOf(store).call(`/cloud_code/jobs/${schedule.objectId}`, { method: "DELETE" });
        store.set(schedulesAtom);
      }}
    />
  );
}

const CONFIG_TYPES = FIELD_TYPES.filter((x) => !["Pointer", "Relation", "Polygon", "Bytes"].includes(x));

export function ConfigParamDialog({ dialog: { param } }: { dialog: Of<"configParam"> }) {
  const t = tools.useText();
  const { date } = useDates();
  const store = useStore();
  const app = useAtomValue(appAtom)!;
  const params = useAtomValue(configAtom).data ?? [];
  const [name, setName] = useState(param?.name ?? "");
  const [type, setType] = useState<FieldType>(param ? configField(param.value).type : "String");
  const [draft, setDraft] = useState<Draft>({ value: param?.value });
  const [masterKeyOnly, setMasterKeyOnly] = useState(param?.masterKeyOnly ?? false);
  // The editor keeps its own text: another value or type needs another editor.
  const [turn, setTurn] = useState(0);
  const clean = name.trim();
  const problem = param || !clean
    ? undefined
    : !FIELD_NAME.test(clean)
    ? t("nameRules")
    : params.some((p) => p.name === clean)
    ? t("nameTaken")
    : undefined;
  const history = param ? readHistory(app.slug, param.name) : [];
  const save = useAction(async () => {
    await zenithOf(store).call("/config", {
      method: "PUT",
      body: { params: { [clean]: draft.value }, masterKeyOnly: { [clean]: masterKeyOnly } },
    });
    if (param && JSON.stringify(param.value) !== JSON.stringify(draft.value)) {
      remember(app.slug, param.name, param.value, app.cloudConfigHistoryLimit);
    }
    store.set(configAtom);
    store.set(dialogAtom, null);
  });
  return (
    <FormModal
      title={param ? <span translate="no">{param.name}</span> : t("newParam")}
      action={t(param ? "save" : "createParam")}
      busy={save.busy}
      error={save.error}
      disabled={!clean || !!problem || !!draft.problem || draft.value === undefined}
      onSubmit={() => void save.start()}
    >
      {param ? null : (
        <Field label={t("name")} error={problem}>
          <Input autoFocus mono spellCheck={false} autoCapitalize="none" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
      )}
      <Field label={t("type")}>
        <Select
          value={type}
          options={CONFIG_TYPES.map((value) => ({ value, label: value }))}
          onValueChange={(v) => {
            setType(v as FieldType);
            setDraft({ value: v === "Boolean" ? false : undefined });
            setTurn(turn + 1);
          }}
        />
      </Field>
      <div className="object__field">
        <label htmlFor="config-value">{t("value")}</label>
        <ValueEditor key={turn} id="config-value" label={t("value")} field={{ type, required: true }} value={draft.value} onChange={setDraft} />
      </div>
      <Checkbox checked={masterKeyOnly} description={t("masterOnlyHint")} onCheckedChange={(v) => setMasterKeyOnly(v === true)}>
        {t("masterOnly")}
      </Checkbox>
      {history.length
        ? (
          <section className="history">
            <h3>{t("history")}</h3>
            <p className="muted">{t("historyHint")}</p>
            <ul className="plain">
              {history.map((h) => (
                <li key={h.at}>
                  <span className="stack">
                    <span className="wrap clamp" translate="no">{toText(h.value)}</span>
                    <span className="muted">{date(h.at)}</span>
                  </span>
                  <Button
                    size="sm"
                    onClick={() => {
                      setType(configField(h.value).type);
                      setDraft({ value: h.value });
                      setTurn(turn + 1);
                    }}
                  >
                    {t("restore")}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )
        : null}
    </FormModal>
  );
}

export function DeleteParamDialog({ dialog: { param } }: { dialog: Of<"deleteParam"> }) {
  const t = tools.useText();
  const store = useStore();
  const app = useAtomValue(appAtom)!;
  return (
    <DeleteDialog
      title={t("deleteParam", { name: param.name })}
      description={t("deleteParamHint")}
      run={async () => {
        await zenithOf(store).call("/config", { method: "PUT", body: { params: { [param.name]: { __op: "Delete" } } } });
        remember(app.slug, param.name, param.value, app.cloudConfigHistoryLimit);
        store.set(configAtom);
      }}
    />
  );
}

export function AudienceDialog({ dialog: { audience } }: { dialog: Of<"audience"> }) {
  const t = tools.useText();
  const store = useStore();
  const [name, setName] = useState(audience?.name ?? "");
  const [query, setQuery] = useState(() => {
    const q = audience?.query;
    return q === undefined ? "" : JSON.stringify(typeof q === "string" ? readObject(q) ?? {} : q, null, 2);
  });
  const parsed = readObject(query);
  const save = useAction(async () => {
    await zenithOf(store).call(audience ? `/push_audiences/${audience.objectId}` : "/push_audiences", {
      method: audience ? "PUT" : "POST",
      body: { name: name.trim(), query: parsed },
    });
    store.set(audiencesAtom);
    store.set(dialogAtom, null);
  });
  return (
    <FormModal
      title={audience?.name ?? t("newAudience")}
      action={t(audience ? "save" : "createAudience")}
      busy={save.busy}
      error={save.error}
      disabled={!name.trim() || !parsed}
      onSubmit={() => void save.start()}
    >
      <Field label={t("name")}><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label={t("query")} hint={t("whereHint")} error={parsed ? undefined : t("jsonInvalid")}>
        <Textarea mono spellCheck={false} rows={4} autoRows placeholder={'{"deviceType": "ios"}'} value={query} onChange={(e) => setQuery(e.target.value)} />
      </Field>
    </FormModal>
  );
}

export function DeleteAudienceDialog({ dialog: { audience } }: { dialog: Of<"deleteAudience"> }) {
  const t = tools.useText();
  const store = useStore();
  return (
    <DeleteDialog
      title={t("deleteAudience", { name: audience.name })}
      description={t("deleteAudienceHint")}
      run={async () => {
        await zenithOf(store).call(`/push_audiences/${audience.objectId}`, { method: "DELETE" });
        store.set(audiencesAtom);
      }}
    />
  );
}

interface UserSession {
  sid: string;
  clientId?: string;
  createdAt?: string;
  lastSeenAt?: { iso: string };
  installationId?: string;
  app?: string;
}
/** The user whose sessions are on screen, for the list that loads them. */
const sessionsOfAtom = atom<string | undefined>(undefined);
const userSessionsAtom = resourceAtom(async (get, signal) => {
  const zenith = get(operatorAtom);
  const id = get(sessionsOfAtom);
  if (!zenith || !id) return [];
  return (await zenith.call<{ results: UserSession[] }>(`/account/users/${encodeURIComponent(id)}/sessions`, { signal })).results;
}, (get) => get(sessionsOfAtom) ?? "");

export function SessionsDialog({ dialog: { userId, name } }: { dialog: Of<"sessions"> }) {
  const t = tools.useText();
  const { date } = useDates();
  const { toast } = useToast();
  const store = useStore();
  const canWrite = useAtomValue(canWriteAtom);
  const [user, setUser] = useAtom(sessionsOfAtom);
  const [sessions, reload] = useAtom(userSessionsAtom);
  useEffect(() => setUser(userId), [userId, setUser]);
  const base = `/account/users/${encodeURIComponent(userId)}/sessions`;
  const end = useAction(async (sid?: string) => {
    await zenithOf(store).call(sid ? `${base}/${encodeURIComponent(sid)}` : `${base}/revoke`, { method: sid ? "DELETE" : "POST" });
    toast({ title: t("sessionsClosed"), intent: "success" });
    reload();
  });
  const close = () => store.set(dialogAtom, null);
  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      title={t("sessionsOf", { name })}
      footer={canWrite && sessions.data?.length
        ? <Button variant="danger" loading={end.busy} onClick={() => void end.start()}>{t("closeAll")}</Button>
        : undefined}
    >
      {end.error ? <Alert tone="danger" role="alert">{end.error}</Alert> : null}
      <Loaded of={user === userId ? sessions : { status: "loading" }} reload={reload}>
        {(rows) =>
          rows.length
            ? (
              <ul className="plain">
                {rows.map((s) => (
                  <li key={s.sid}>
                    <span className="stack">
                      <span>{[s.app ?? s.clientId, s.installationId].filter(Boolean).join(", ") || s.sid}</span>
                      <span className="muted">{t("started")}: {date(s.createdAt)}. {t("lastUsed")}: {date(s.lastSeenAt?.iso)}</span>
                    </span>
                    {canWrite ? <Button size="sm" disabled={end.busy} onClick={() => void end.start(s.sid)}>{t("closeSession")}</Button> : null}
                  </li>
                ))}
              </ul>
            )
            : <p className="muted">{t("noSessions")}</p>}
      </Loaded>
    </Modal>
  );
}
