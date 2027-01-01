import { atom, useAtom, useAtomValue, useSetAtom, type WritableAtom } from "jotai";
import { type ReactNode, useEffect, useState } from "react";
import { Badge, Button, Checkbox, CheckboxGroup, CodeBlock, Field, Input, Modal, Select, Textarea, useToast } from "@zuccadev-labs/zuix/zui";
import { type Resource, resourceAtom } from "@core/state/resource";
import { useAction } from "@core/ui/use-action";
import {
  apiKeysAtom,
  type ApiKey,
  type Attempt,
  canWriteAtom,
  classNamesAtom,
  type Dialog,
  devicesAtom,
  dialogAtom,
  endpointsAtom,
  flagsAtom,
  licensesAtom,
  hasPieceAtom,
  type Message,
  microAppsAtom,
  operatorAtom,
  ruleActionsAtom,
  type RuleRun,
  rulesAtom,
  SCOPES,
  tenantsAtom,
} from "../../state";
import { tools } from "../../i18n/tools";
import { zen, type ZenKey } from "../../i18n/zenith";
import { LatestOnly, Loaded } from "../../ui/Page";
import { FormModal } from "../browser/dialogs/FormModal";
import { StatusBadge } from "../tools/Cloud";
import { readObject, useDates } from "../tools/format";
import { CustomFieldForm, CustomObjectForm, SegmentForm, SegmentPeople } from "./DataDialogs";
import { useCall, useOpen } from "./parts";

type Of<K extends Dialog["kind"]> = Extract<Dialog, { kind: K }>;

/** The dialogs of Zenith's own sections. */
export default function ZenithDialogs({ dialog }: { dialog: Dialog }) {
  switch (dialog.kind) {
    case "confirm":
      return <Confirm dialog={dialog} />;
    case "secret":
      return <Secret dialog={dialog} />;
    case "apiKey":
      return <NewKey />;
    case "rotateKey":
      return <RotateKey dialog={dialog} />;
    case "endpoint":
      return <EndpointForm dialog={dialog} />;
    case "deliveries":
      return <Deliveries dialog={dialog} />;
    case "rule":
      return <RuleForm dialog={dialog} />;
    case "ruleRuns":
      return <RuleRuns dialog={dialog} />;
    case "tryRule":
      return <TryRule dialog={dialog} />;
    case "flag":
      return <FlagForm dialog={dialog} />;
    case "tryFlag":
      return <TryFlag dialog={dialog} />;
    case "device":
      return <NewDevice />;
    case "erasePerson":
      return <ErasePerson dialog={dialog} />;
    case "segment":
      return <SegmentForm segment={dialog.segment} />;
    case "segmentPeople":
      return <SegmentPeople segment={dialog.segment} />;
    case "customObject":
      return <CustomObjectForm object={dialog.object} />;
    case "customField":
      return <CustomFieldForm object={dialog.object} field={dialog.field} />;
    case "tenant":
      return <NewTenant />;
    case "members":
      return <Members dialog={dialog} />;
    case "deleteTenant":
      return <DeleteTenant dialog={dialog} />;
    case "license":
      return <LicenseForm dialog={dialog} />;
    default:
      return null;
  }
}

const isDialog = (x: unknown): x is Dialog => !!x && typeof x === "object" && (x as { kind?: unknown }).kind === "secret";

function Confirm({ dialog: { title, description, action, danger, run } }: { dialog: Of<"confirm"> }) {
  const open = useOpen();
  const go = useAction(async () => {
    const next = await run();
    open(isDialog(next) ? next : null);
  });
  return <FormModal size="sm" title={title} description={description} action={action} danger={danger} busy={go.busy} error={go.error} onSubmit={() => void go.start()} />;
}

/** Closed only by its button: what it shows cannot be read again. */
function Secret({ dialog: { title, value } }: { dialog: Of<"secret"> }) {
  const z = zen.useText();
  const open = useOpen();
  return (
    <Modal open dismissible={false} title={title} description={z("secretOnce")} footer={<Button variant="primary" onClick={() => open(null)}>{z("done")}</Button>}>
      <CodeBlock label={title} code={value} wrap />
    </Modal>
  );
}

function NewKey() {
  const z = zen.useText();
  const t = tools.useText();
  const open = useOpen();
  const call = useCall();
  const tenants = useAtomValue(tenantsAtom).data ?? [];
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>([]);
  const [expiresIn, setExpiresIn] = useState("90d");
  const [tenantId, setTenantId] = useState("");
  const save = useAction(async () => {
    const { key } = await call<{ key: string }>("/zen/api-keys", "POST", {
      name: name.trim(),
      scopes,
      ...(expiresIn === "never" ? {} : { expiresIn }),
      ...(tenantId ? { tenantId } : {}),
    }, [apiKeysAtom]);
    open({ kind: "secret", title: z("yourKey"), value: key });
  });
  return (
    <FormModal title={z("newKey")} action={z("newKey")} busy={save.busy} error={save.error} disabled={!name.trim() || !scopes.length} onSubmit={() => void save.start()}>
      <Field label={t("name")}><Input autoFocus value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></Field>
      <CheckboxGroup
        className="columns"
        label={z("scopes")}
        description={scopes.length ? undefined : z("scopesMissing")}
        options={SCOPES.map((s) => ({ value: s, label: s }))}
        value={scopes}
        onValueChange={setScopes}
      />
      <Field label={z("expires")}>
        <Select value={expiresIn} onValueChange={setExpiresIn} options={["30d", "90d", "1y", "never"].map((value) => ({ value, label: z(`expiry_${value}` as ZenKey) }))} />
      </Field>
      {tenants.length
        ? (
          <Field label={z("customer")} hint={t("optional")}>
            <Select value={tenantId} onValueChange={setTenantId} options={[{ value: "", label: "–" }, ...tenants.map((c) => ({ value: c.tenantId, label: c.name }))]} />
          </Field>
        )
        : null}
    </FormModal>
  );
}

function RotateKey({ dialog: { apiKey } }: { dialog: { apiKey: ApiKey } }) {
  const z = zen.useText();
  const open = useOpen();
  const call = useCall();
  const go = useAction(async () => {
    const { key } = await call<{ key: string }>(`/zen/api-keys/${encodeURIComponent(apiKey.id)}/rotate`, "POST", {}, [apiKeysAtom]);
    open({ kind: "secret", title: z("yourKey"), value: key });
  });
  return <FormModal size="sm" title={z("rotateKey", { name: apiKey.name })} description={z("rotateHint")} action={z("rotate")} busy={go.busy} error={go.error} onSubmit={() => void go.start()} />;
}

const names = (text: string) => text.split(",").map((s) => s.trim()).filter(Boolean);
const words = (text: string) => text.split(/[\s,]+/).filter(Boolean);

function EndpointForm({ dialog: { endpoint } }: { dialog: Of<"endpoint"> }) {
  const z = zen.useText();
  const t = tools.useText();
  const open = useOpen();
  const call = useCall();
  const [name, setName] = useState(endpoint?.name ?? "");
  const [url, setUrl] = useState(endpoint?.url ?? "");
  const [events, setEvents] = useState(endpoint?.events.join(", ") ?? "");
  const save = useAction(async () => {
    const body = { name: name.trim(), url: url.trim(), events: words(events) };
    if (endpoint) {
      await call(`/zen/webhooks/${endpoint.objectId}`, "PUT", body, [endpointsAtom]);
      return open(null);
    }
    const { secret } = await call<{ secret: string }>("/zen/webhooks", "POST", body, [endpointsAtom]);
    open({ kind: "secret", title: z("yourSecret"), value: secret });
  });
  return (
    <FormModal
      title={z(endpoint ? "editEndpoint" : "newEndpoint")}
      action={endpoint ? t("save") : z("newEndpoint")}
      busy={save.busy}
      error={save.error}
      disabled={!name.trim() || !url.trim() || !words(events).length}
      onSubmit={() => void save.start()}
    >
      <Field label={t("name")}><Input autoFocus maxLength={100} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label={z("url")}><Input type="url" inputMode="url" placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
      <Field label={z("events")} hint={z("eventsHint")}><Input mono spellCheck={false} value={events} onChange={(e) => setEvents(e.target.value)} /></Field>
    </FormModal>
  );
}

function FlagForm({ dialog: { flag } }: { dialog: Of<"flag"> }) {
  const z = zen.useText();
  const t = tools.useText();
  const open = useOpen();
  const call = useCall();
  const segmentation = useAtomValue(hasPieceAtom)("segmentation");
  const aimed = flag?.targeting ?? {};
  const [name, setName] = useState("");
  const [description, setDescription] = useState(flag?.description ?? "");
  const [percent, setPercent] = useState(String(flag?.rolloutPercentage ?? 100));
  const [users, setUsers] = useState(aimed.users?.join(", ") ?? "");
  // A role or a segment may have spaces in its name.
  const [roles, setRoles] = useState(aimed.roles?.join(", ") ?? "");
  const [segments, setSegments] = useState(aimed.segments?.join(", ") ?? "");
  const [beta, setBeta] = useState(aimed.beta === true);
  const [clientVisible, setClientVisible] = useState(flag?.clientVisible === true);
  const rolloutPercentage = Number(percent);
  const wrong = !percent.trim() || !(rolloutPercentage >= 0 && rolloutPercentage <= 100);
  const save = useAction(async () => {
    const body = {
      description: description.trim(),
      rolloutPercentage,
      targeting: { users: words(users), roles: names(roles), segments: names(segments), beta },
      clientVisible,
    };
    if (flag) await call(`/zen/flags/${encodeURIComponent(flag.name)}`, "PUT", body, [flagsAtom]);
    else await call("/zen/flags", "POST", { name: name.trim(), ...body }, [flagsAtom]);
    open(null);
  });
  return (
    <FormModal
      title={flag ? z("editFlag", { name: flag.name }) : z("newFlag")}
      description={flag ? undefined : z("newFlagHint")}
      action={flag ? t("save") : z("newFlag")}
      busy={save.busy}
      error={save.error}
      disabled={(!flag && !/^[\w.-]{1,128}$/.test(name.trim())) || wrong}
      onSubmit={() => void save.start()}
    >
      {flag ? null : <Field label={t("name")} hint={z("flagNameHint")}><Input autoFocus mono spellCheck={false} maxLength={128} value={name} onChange={(e) => setName(e.target.value)} /></Field>}
      <Field label={z("description")} hint={t("optional")}><Input maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
      <Field label={z("flagPercent")} hint={z("flagPercentHint")}><Input type="number" min={0} max={100} step="any" value={percent} onChange={(e) => setPercent(e.target.value)} /></Field>
      <Field label={z("flagUserIds")} hint={z("flagUserIdsHint")}><Input mono spellCheck={false} value={users} onChange={(e) => setUsers(e.target.value)} /></Field>
      <Field label={z("flagRoles")} hint={z("byCommas")}><Input spellCheck={false} value={roles} onChange={(e) => setRoles(e.target.value)} /></Field>
      {segmentation || segments ? <Field label={z("flagSegments")} hint={z("byCommas")}><Input spellCheck={false} value={segments} onChange={(e) => setSegments(e.target.value)} /></Field> : null}
      <Checkbox checked={beta} onCheckedChange={(v) => setBeta(v === true)}>{z("flagBetaToo")}</Checkbox>
      <Checkbox checked={clientVisible} onCheckedChange={(v) => setClientVisible(v === true)}>{z("flagClientVisible")}</Checkbox>
    </FormModal>
  );
}

function TryFlag({ dialog: { flag } }: { dialog: Of<"tryFlag"> }) {
  const z = zen.useText();
  const call = useCall();
  const [userId, setUserId] = useState("");
  const [answer, setAnswer] = useState<{ enabled: boolean; reason: string }>();
  const go = useAction(async () => {
    setAnswer(undefined);
    setAnswer(await call(`/zen/flags/${encodeURIComponent(flag.name)}/evaluate?userId=${encodeURIComponent(userId.trim())}`, "GET"));
  });
  const reasons = ["off", "everyone", "target", "rollout", "not-included"];
  return (
    <FormModal size="sm" title={z("tryFlagOf", { name: flag.name })} action={z("tryFlag")} busy={go.busy} error={go.error} disabled={!userId.trim()} onSubmit={() => void go.start()}>
      <Field label={z("personId")}><Input autoFocus mono autoComplete="off" spellCheck={false} value={userId} onChange={(e) => setUserId(e.target.value)} /></Field>
      <div role="status">
        {answer
          ? (
            <p>
              <Badge tone={answer.enabled ? "success" : "neutral"}>{z(answer.enabled ? "flagYes" : "flagNo")}</Badge>{" "}
              {reasons.includes(answer.reason) ? z(`flag_${answer.reason}` as ZenKey) : answer.reason}
            </p>
          )
          : null}
      </div>
    </FormModal>
  );
}

function NewDevice() {
  const z = zen.useText();
  const t = tools.useText();
  const open = useOpen();
  const call = useCall();
  const [deviceId, setDeviceId] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState("");
  const body = { deviceId: deviceId.trim(), name: name.trim(), type: type.trim() };
  const save = useAction(async () => {
    const { deviceToken } = await call<{ deviceToken: string }>("/iot/devices", "POST", body, [devicesAtom]);
    open({ kind: "secret", title: z("yourToken"), value: deviceToken });
  });
  return (
    <FormModal title={z("newDevice")} action={z("newDevice")} busy={save.busy} error={save.error} disabled={!body.deviceId || !body.name || !body.type} onSubmit={() => void save.start()}>
      <Field label={z("deviceId")} hint={z("deviceIdHint")}><Input autoFocus mono spellCheck={false} value={deviceId} onChange={(e) => setDeviceId(e.target.value)} /></Field>
      <Field label={t("name")}><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label={z("deviceType")} hint={z("deviceTypeHint")}><Input spellCheck={false} value={type} onChange={(e) => setType(e.target.value)} /></Field>
    </FormModal>
  );
}

/** It cannot be undone, so the id is typed again. */
function ErasePerson({ dialog: { userId } }: { dialog: Of<"erasePerson"> }) {
  const z = zen.useText();
  const open = useOpen();
  const call = useCall();
  const { toast } = useToast();
  const [again, setAgain] = useState("");
  const go = useAction(async () => {
    const { deletedFrom, files, keptFiles } = await call<{ deletedFrom: string[]; files: number; keptFiles: number }>(`/gdpr/user/${encodeURIComponent(userId)}`, "DELETE");
    toast({
      title: z("personErased", { userId }),
      description: [z("personErasedFrom", { classes: deletedFrom.join(", "), files }), ...(keptFiles ? [z("personKept", { files: keptFiles })] : [])].join(" "),
      intent: "success",
    });
    open(null);
  });
  return (
    <FormModal size="sm" danger title={z("personEraseOf", { userId })} description={z("personEraseHint")} action={z("personErase")} busy={go.busy} error={go.error} disabled={again.trim() !== userId} onSubmit={() => void go.start()}>
      <Field label={z("personAgain", { userId })}><Input autoFocus mono autoComplete="off" spellCheck={false} value={again} onChange={(e) => setAgain(e.target.value)} /></Field>
    </FormModal>
  );
}

/** What a list inside a dialog is about, so its atom knows what to load. */
const subjectAtom = atom<string | undefined>(undefined);
const lines = <T,>(route: (id: string) => string) =>
  resourceAtom(async (get, signal) => {
    const zenith = get(operatorAtom);
    const id = get(subjectAtom);
    return zenith && id ? (await zenith.call<{ results?: T[] }>(route(encodeURIComponent(id)), { signal })).results ?? [] : [];
  }, (get) => get(subjectAtom) ?? "");
const messagesAtom = lines<Message>((id) => `/zen/webhooks/${id}/messages`);
const ruleRunsAtom = lines<RuleRun>((id) => `/zen/automation/rules/${id}/logs?limit=50`);
const membersAtom = lines<{ userId: string; role?: string }>((id) => `/tenants/${id}/members`);

function ListModal<T>({ title, subject, list, empty, max = Infinity, children }: {
  title: string;
  subject: string;
  list: WritableAtom<Resource<T[]>, [], void>;
  empty: string;
  /** How many Zenith gives at most, the newest. */
  max?: number;
  children: (row: T) => ReactNode;
}) {
  const open = useOpen();
  const [current, setSubject] = useAtom(subjectAtom);
  const [resource, reload] = useAtom(list);
  useEffect(() => setSubject(subject), [subject, setSubject]);
  return (
    <Modal open size="lg" fullScreen="compact" onOpenChange={(o) => !o && open(null)} title={title}>
      <Loaded of={current === subject ? resource : { status: "loading" }} reload={reload}>
        {(rows) => rows.length ? <><LatestOnly rows={rows} max={max} /><ul className="plain">{rows.map(children)}</ul></> : <p className="muted">{empty}</p>}
      </Loaded>
    </Modal>
  );
}

function Deliveries({ dialog: { endpoint } }: { dialog: Of<"deliveries"> }) {
  const z = zen.useText();
  return (
    <ListModal<Message> title={endpoint.name} subject={endpoint.objectId} list={messagesAtom} empty={z("noMessages")} max={100}>
      {(m) => <MessageLine key={m.messageId} endpoint={endpoint.objectId} message={m} />}
    </ListModal>
  );
}

function MessageLine({ endpoint, message: m }: { endpoint: string; message: Message }) {
  const z = zen.useText();
  const { date } = useDates();
  const call = useCall();
  const canWrite = useAtomValue(canWriteAtom);
  const [attempts, setAttempts] = useState<Attempt[]>();
  const at = `/zen/webhooks/${endpoint}/messages/${encodeURIComponent(m.messageId)}`;
  const see = useAction(async () => setAttempts((await call<{ results?: Attempt[] }>(`${at}/attempts`, "GET")).results ?? []));
  const again = useAction(() => call(`${at}/redeliver`, "POST", {}, [messagesAtom]));
  const known = ["pending", "succeeded", "failed"].includes(m.status);
  return (
    <li>
      <span className="stack">
        <span>
          <code translate="no">{m.type}</code>{" "}
          <Badge tone={m.status === "succeeded" ? "success" : m.status === "failed" ? "danger" : "neutral"}>{known ? z(`message_${m.status}` as ZenKey) : m.status}</Badge>
        </span>
        <span className="muted">{date(m.createdAt)}. {z("attemptsCount", { count: m.attempts })}</span>
        {m.lastError ? <span className="bad">{m.lastError}</span> : null}
        {see.error ?? again.error ? <span className="bad" role="alert">{see.error ?? again.error}</span> : null}
        {attempts
          ? (
            <ol className="attempts">
              {attempts.map((a) => (
                <li key={a.objectId ?? a.attempt}>
                  {date(a.at)}: {a.statusCode || a.error || "–"}
                  {a.statusCode && a.error ? ` (${a.error})` : ""}
                  {a.durationMs === undefined ? "" : `, ${a.durationMs} ms`}
                </li>
              ))}
            </ol>
          )
          : null}
      </span>
      <span className="page__actions">
        {m.attempts && !attempts ? <Button size="sm" loading={see.busy} onClick={() => void see.start()}>{z("attempts")}</Button> : null}
        {canWrite && m.status !== "pending" ? <Button size="sm" loading={again.busy} onClick={() => void again.start()}>{z("redeliver")}</Button> : null}
      </span>
    </li>
  );
}

function readList(text: string): unknown[] | undefined {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) && v.length ? v : undefined;
  } catch {
    return undefined;
  }
}

function RuleForm({ dialog: { rule } }: { dialog: Of<"rule"> }) {
  const z = zen.useText();
  const t = tools.useText();
  const open = useOpen();
  const call = useCall();
  const classes = useAtomValue(classNamesAtom);
  const kinds = useAtomValue(ruleActionsAtom).data ?? [];
  const [name, setName] = useState(rule?.name ?? "");
  const [event, setEvent] = useState(rule?.trigger.event ?? "");
  const [className, setClassName] = useState(rule?.trigger.className ?? "");
  const [conditions, setConditions] = useState(rule?.trigger.conditions ? JSON.stringify(rule.trigger.conditions, null, 2) : "");
  const [actions, setActions] = useState(JSON.stringify(rule?.actions ?? [{ type: "create_task", params: { title: "" } }], null, 2));
  const when = readObject(conditions);
  const list = readList(actions);
  const save = useAction(async () => {
    const body = {
      name: name.trim(),
      trigger: { event: event.trim(), ...(className ? { className } : {}), ...(conditions.trim() ? { conditions: when } : {}) },
      actions: list,
    };
    await call(rule ? `/zen/automation/rules/${rule.objectId}` : "/zen/automation/rules", rule ? "PUT" : "POST", body, [rulesAtom]);
    open(null);
  });
  return (
    <FormModal
      size="lg"
      title={z(rule ? "editRule" : "newRule")}
      action={rule ? t("save") : z("newRule")}
      busy={save.busy}
      error={save.error}
      disabled={!name.trim() || !event.trim() || !when || !list}
      onSubmit={() => void save.start()}
    >
      <Field label={t("name")}><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label={z("event")} hint={z("eventHint")}><Input mono spellCheck={false} value={event} onChange={(e) => setEvent(e.target.value)} /></Field>
      <Field label={z("className")} hint={t("optional")}>
        <Select value={className} onValueChange={setClassName} options={[{ value: "", label: "–" }, ...classes.map((c) => ({ value: c, label: c }))]} />
      </Field>
      <Field label={z("conditions")} hint={z("conditionsHint")} error={when ? undefined : z("conditionsInvalid")}>
        <Textarea mono spellCheck={false} rows={2} autoRows value={conditions} onChange={(e) => setConditions(e.target.value)} />
      </Field>
      <Field label={z("actionsDo")} hint={z("actionsHint", { actions: kinds.join(", ") })} error={list ? undefined : z("actionsInvalid")}>
        <Textarea mono spellCheck={false} rows={6} autoRows value={actions} onChange={(e) => setActions(e.target.value)} />
      </Field>
    </FormModal>
  );
}

function RunLine({ run }: { run: RuleRun }) {
  const { date } = useDates();
  return (
    <span className="stack">
      <span><StatusBadge status={run.status === "success" ? "succeeded" : run.status === "error" ? "failed" : run.status} /> {date(run.createdAt)}</span>
      {run.triggerEvent ? <code className="muted" translate="no">{run.triggerEvent}</code> : null}
      {run.error ? <span className="bad">{run.error}</span> : null}
    </span>
  );
}

function RuleRuns({ dialog: { rule } }: { dialog: Of<"ruleRuns"> }) {
  const z = zen.useText();
  return (
    <ListModal<RuleRun> title={rule.name} subject={rule.objectId} list={ruleRunsAtom} empty={z("noRuleRuns")} max={50}>
      {(r) => <li key={r.objectId}><RunLine run={r} /></li>}
    </ListModal>
  );
}

function TryRule({ dialog: { rule } }: { dialog: Of<"tryRule"> }) {
  const z = zen.useText();
  const t = tools.useText();
  const call = useCall();
  const [sample, setSample] = useState("");
  const [log, setLog] = useState<RuleRun>();
  const record = readObject(sample);
  const go = useAction(async () => {
    setLog(undefined);
    setLog((await call<{ log: RuleRun }>(`/zen/automation/rules/${rule.objectId}/test`, "POST", record, [rulesAtom])).log);
  });
  return (
    <FormModal title={z("testRuleNow", { name: rule.name })} description={z("testRuleHint")} action={z("testRule")} busy={go.busy} error={go.error} disabled={!record} onSubmit={() => void go.start()}>
      <Field label={z("sample")} hint={t("optional")} error={record ? undefined : t("jsonInvalid")}>
        <Textarea autoFocus mono spellCheck={false} rows={4} autoRows placeholder="{}" value={sample} onChange={(e) => setSample(e.target.value)} />
      </Field>
      {log ? <div role="status"><RunLine run={log} /></div> : null}
    </FormModal>
  );
}

function NewTenant() {
  const z = zen.useText();
  const t = tools.useText();
  const open = useOpen();
  const call = useCall();
  const [name, setName] = useState("");
  const [id, setId] = useState("");
  const save = useAction(async () => {
    await call("/tenants", "POST", { tenantId: id.trim(), name: name.trim() }, [tenantsAtom]);
    open(null);
  });
  return (
    <FormModal title={z("newTenant")} action={z("newTenant")} busy={save.busy} error={save.error} disabled={!name.trim() || !id.trim()} onSubmit={() => void save.start()}>
      <Field label={t("name")}><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label={z("tenantId")} hint={z("tenantIdHint")}><Input mono spellCheck={false} value={id} onChange={(e) => setId(e.target.value)} /></Field>
    </FormModal>
  );
}

function Members({ dialog: { tenant } }: { dialog: Of<"members"> }) {
  const z = zen.useText();
  return (
    <ListModal<{ userId: string; role?: string }> title={z("membersOf", { name: tenant.name })} subject={tenant.tenantId} list={membersAtom} empty={z("noMembers")}>
      {(m) => (
        <li key={m.userId}>
          <code translate="no">{m.userId}</code>
          <Badge>{m.role ?? "member"}</Badge>
        </li>
      )}
    </ListModal>
  );
}

function DeleteTenant({ dialog: { tenant } }: { dialog: Of<"deleteTenant"> }) {
  const z = zen.useText();
  const t = tools.useText();
  const open = useOpen();
  const call = useCall();
  const [erase, setErase] = useState(false);
  const go = useAction(async () => {
    await call(`/tenants/${encodeURIComponent(tenant.tenantId)}${erase ? "?eraseData=true" : ""}`, "DELETE", undefined, [tenantsAtom]);
    open(null);
  });
  return (
    <FormModal size="sm" danger title={z("deleteTenant", { name: tenant.name })} description={z("deleteTenantHint")} action={t("remove")} busy={go.busy} error={go.error} onSubmit={() => void go.start()}>
      <Checkbox checked={erase} onCheckedChange={(v) => setErase(v === true)}>{z("eraseData")}</Checkbox>
    </FormModal>
  );
}

function LicenseForm({ dialog: { license } }: { dialog: Of<"license"> }) {
  const z = zen.useText();
  const t = tools.useText();
  const close = useSetAtom(dialogAtom);
  const call = useCall();
  const apps = useAtomValue(microAppsAtom).data ?? [];
  const tenants = useAtomValue(tenantsAtom).data ?? [];
  const [tenantId, setTenantId] = useState(license?.tenantId ?? tenants[0]?.tenantId ?? "");
  const [app, setApp] = useState(license?.app ?? apps[0]?.id ?? "");
  const plans = Object.keys(apps.find((a) => a.id === app)?.plans ?? {});
  const [chosen, setPlan] = useState(license?.plan ?? "");
  const plan = !plans.length || plans.includes(chosen) ? chosen : plans[0]!;
  const [status, setStatus] = useState(license?.status ?? "active");
  const [ends, setEnds] = useState(license?.expiresAt?.slice(0, 10) ?? "");
  const [unlimited, setUnlimited] = useState(license?.unlimited === true);
  const save = useAction(async () => {
    const expiresAt = ends ? new Date(`${ends}T23:59:59Z`).toISOString() : license ? null : undefined;
    await call(license ? `/licenses/${license.objectId}` : "/licenses", license ? "PUT" : "POST", {
      ...(license ? {} : { tenantId, app }),
      plan,
      status,
      unlimited,
      expiresAt,
    }, [licensesAtom]);
    close(null);
  });
  return (
    <FormModal
      title={z(license ? "editLicense" : "newLicense")}
      description={license ? `${license.tenantId}, ${license.app}` : undefined}
      action={license ? t("save") : z("newLicense")}
      busy={save.busy}
      error={save.error}
      disabled={!tenantId || !app || !plan}
      onSubmit={() => void save.start()}
    >
      {license ? null : (
        <>
          <Field label={z("customer")}>
            {tenants.length
              ? <Select value={tenantId} onValueChange={setTenantId} options={tenants.map((c) => ({ value: c.tenantId, label: c.name }))} />
              : <Input autoFocus value={tenantId} onChange={(e) => setTenantId(e.target.value)} />}
          </Field>
          <Field label={z("app")}><Select value={app} onValueChange={setApp} options={apps.map((a) => ({ value: a.id, label: a.id }))} /></Field>
        </>
      )}
      <Field label={z("plan")}>
        {plans.length
          ? <Select value={plan} onValueChange={setPlan} options={plans.map((p) => ({ value: p, label: p }))} />
          : <Input value={chosen} onChange={(e) => setPlan(e.target.value)} />}
      </Field>
      <Field label={z("status")}>
        <Select value={status} onValueChange={(v) => setStatus(v as typeof status)} options={(["active", "suspended", "revoked"] as const).map((v) => ({ value: v, label: z(`license_${v}`) }))} />
      </Field>
      <Field label={z("ends")} hint={t("optional")}><Input type="date" value={ends} onChange={(e) => setEnds(e.target.value)} /></Field>
      <Checkbox checked={unlimited} onCheckedChange={(v) => setUnlimited(v === true)}>{z("unlimited")}</Checkbox>
    </FormModal>
  );
}
