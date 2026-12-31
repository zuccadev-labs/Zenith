import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { type FormEvent, useDeferredValue, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Alert, Button, Checkbox, ConfirmDialog, DataTable, EmptyState, Field, IconButton, Input, Select, Textarea, useToast } from "@zuccadev-labs/zuix/zui";
import { coreTexts, describeError } from "@core/i18n/core";
import { useAction } from "@core/ui/use-action";
import { appAtom, audiencesAtom, canWriteAtom, dialogAtom, operatorAtom, pushesAtom, serverFeaturesAtom } from "../../state";
import { tools } from "../../i18n/tools";
import { useSlug } from "../../ui/navigation";
import { LatestOnly, Loaded, Page, Refresh } from "../../ui/Page";
import { StatusBadge } from "./Cloud";
import { readObject, useDates } from "./format";

type Tab = "send" | "sent" | "audiences";

export default function Push() {
  const t = tools.useText();
  const slug = useSlug();
  const navigate = useNavigate();
  const store = useStore();
  const canWrite = useAtomValue(canWriteAtom);
  const push = useAtomValue(serverFeaturesAtom).push ?? {};
  const open = useSetAtom(dialogAtom);
  const canSend = canWrite && push.immediatePush === true;
  const { tab = canSend ? "send" : "sent" } = useParams();
  const go = (next: string) => navigate(`/apps/${encodeURIComponent(slug)}/push/${next}`);
  return (
    <Page
      title={t("section_push")}
      tabs={[
        ...(canSend ? [{ value: "send" as const, label: t("newPush") }] : []),
        { value: "sent" as const, label: t("sent") },
        ...(push.pushAudiences ? [{ value: "audiences" as const, label: t("audiences") }] : []),
      ]}
      tab={tab as Tab}
      onTab={go}
      actions={tab === "send" ? null : (
        <>
          <Refresh onClick={() => tab === "audiences" ? store.set(audiencesAtom) : store.set(pushesAtom)} />
          {tab === "audiences" && canWrite
            ? <Button variant="primary" icon="plus" onClick={() => open({ kind: "audience" })}>{t("newAudience")}</Button>
            : null}
        </>
      )}
    >
      {tab === "audiences" ? <Audiences /> : tab === "send" && canSend ? <Send onSent={() => go("sent")} /> : <Sent />}
    </Page>
  );
}

type Target = "everyone" | "audience" | "channels" | "where";

/** How many devices with a token match, or why it cannot be counted. */
function useReach(where: Record<string, unknown> | undefined) {
  const zenith = useAtomValue(operatorAtom)!;
  const key = useDeferredValue(where ? JSON.stringify(where) : undefined);
  const [reach, setReach] = useState<number>();
  useEffect(() => {
    setReach(undefined);
    if (key === undefined) return;
    const control = new AbortController();
    const wait = setTimeout(() => {
      zenith.find("_Installation", { where: { $and: [JSON.parse(key), { deviceToken: { $exists: true } }] }, count: true, limit: 0 }, control.signal)
        .then((r) => setReach(r.count ?? 0), () => {});
    }, 300);
    return () => {
      clearTimeout(wait);
      control.abort();
    };
  }, [key, zenith]);
  return reach;
}

const instant = (local: string): string | undefined => local ? new Date(local).toISOString() : undefined;

function Send({ onSent }: { onSent: () => void }) {
  const t = tools.useText();
  const c = coreTexts.useText();
  const { toast } = useToast();
  const store = useStore();
  const zenith = useAtomValue(operatorAtom)!;
  const app = useAtomValue(appAtom)!;
  const features = useAtomValue(serverFeaturesAtom).push ?? {};
  const audiences = useAtomValue(audiencesAtom).data ?? [];
  const [target, setTarget] = useState<Target>("everyone");
  const [audience, setAudience] = useState("");
  const [channels, setChannels] = useState("");
  const [where, setWhere] = useState("");
  const [title, setTitle] = useState("");
  const [alert, setAlert] = useState("");
  const [localized, setLocalized] = useState<Record<string, string>>({});
  const [data, setData] = useState("");
  const [badge, setBadge] = useState(false);
  const [later, setLater] = useState("");
  const [expires, setExpires] = useState("");
  const [asking, setAsking] = useState(false);

  const list = channels.split(",").map((x) => x.trim()).filter(Boolean);
  const query = readObject(where);
  const chosen = audiences.find((a) => a.objectId === audience);
  const stored = typeof chosen?.query === "string" ? readObject(chosen.query) : chosen?.query as Record<string, unknown> | undefined;
  const matches = target === "everyone"
    ? {}
    : target === "audience"
    ? stored
    : target === "channels"
    ? list.length ? { channels: { $in: list } } : undefined
    : where.trim() ? query : undefined;
  const reach = useReach(matches);
  const extra = readObject(data);
  const devices = t("devices", { count: reach ?? 0 });

  const send = useAction(async () => {
    const answer = await zenith.call<{ status?: string; sent?: number; failed?: number }>("/push", {
      method: "POST",
      body: {
        ...(target === "audience" ? { audience_id: audience } : target === "channels" ? { channels: list } : { where: matches }),
        data: {
          ...extra,
          alert,
          ...(title ? { title } : {}),
          ...(badge ? { badge: "Increment" } : {}),
          ...Object.fromEntries(Object.entries(localized).filter(([, v]) => v).map(([k, v]) => [`alert-${k}`, v])),
        },
        push_time: instant(later),
        expiration_time: instant(expires),
      },
    });
    store.set(pushesAtom);
    toast({
      title: answer.status === "succeeded" || answer.status === "failed"
        ? t("pushDone", { sent: answer.sent ?? 0, failed: answer.failed ?? 0 })
        : t("pushQueued"),
      intent: answer.failed ? "warning" : "success",
    });
    onSent();
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) setAsking(true);
  };
  const ready = !!alert.trim() && !!matches && !!extra && !!reach;
  return (
    <form className="dash-form page__form" onSubmit={submit}>
      {send.cause ? <Alert tone="danger" role="alert">{describeError(send.cause, c)}</Alert> : null}
      <Field label={t("pushTo")} hint={matches && reach !== undefined ? devices : undefined}>
        <Select
          value={target}
          options={[
            { value: "everyone", label: t("pushEveryone") },
            ...(audiences.length ? [{ value: "audience", label: t("pushAudience") }] : []),
            { value: "channels", label: t("pushChannels") },
            { value: "where", label: t("pushWhere") },
          ]}
          onValueChange={(v) => setTarget(v as Target)}
        />
      </Field>
      {target === "audience"
        ? (
          <Field label={t("audience")}>
            <Select value={audience} options={audiences.map((a) => ({ value: a.objectId, label: a.name }))} onValueChange={setAudience} />
          </Field>
        )
        : target === "channels"
        ? (
          <Field label={t("channels")} hint={t("channelsHint")}>
            <Input spellCheck={false} autoCapitalize="none" value={channels} onChange={(e) => setChannels(e.target.value)} />
          </Field>
        )
        : target === "where"
        ? (
          <Field label={t("query")} hint={t("whereHint")} error={query ? undefined : t("jsonInvalid")}>
            <Textarea mono spellCheck={false} rows={3} autoRows placeholder={'{"deviceType": "ios"}'} value={where} onChange={(e) => setWhere(e.target.value)} />
          </Field>
        )
        : null}
      <Field label={t("pushTitle")} hint={t("optional")}>
        <Input value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label={t("pushText")}>
        <Textarea rows={2} autoRows value={alert} onChange={(e) => setAlert(e.target.value)} />
      </Field>
      {features.localization
        ? app.supportedPushLocales.map((locale) => (
          <Field key={locale} label={t("localized", { locale })} hint={t("optional")}>
            <Input lang={locale} value={localized[locale] ?? ""} onChange={(e) => setLocalized({ ...localized, [locale]: e.target.value })} />
          </Field>
        ))
        : null}
      <Checkbox checked={badge} onCheckedChange={(v) => setBadge(v === true)}>{t("badge")}</Checkbox>
      <Field label={t("pushData")} hint={t("pushDataHint")} error={extra ? undefined : t("jsonInvalid")}>
        <Textarea mono spellCheck={false} rows={2} autoRows placeholder="{}" value={data} onChange={(e) => setData(e.target.value)} />
      </Field>
      {features.scheduledPush
        ? (
          <Field label={t("schedulePush")} hint={t("optional")}>
            <Input type="datetime-local" value={later} onChange={(e) => setLater(e.target.value)} />
          </Field>
        )
        : null}
      <Field label={t("expires")} hint={t("optional")}>
        <Input type="datetime-local" value={expires} onChange={(e) => setExpires(e.target.value)} />
      </Field>
      <div className="dash-row">
        <Button type="submit" variant="primary" icon="paper-airplane" disabled={!ready} loading={send.busy}>{t("sendPush")}</Button>
      </div>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t("confirmPush", { devices })}
        description={t("confirmPushHint")}
        confirmLabel={t("sendPush")}
        onConfirm={() => {
          setAsking(false);
          void send.start();
        }}
      />
    </form>
  );
}

function Sent() {
  const t = tools.useText();
  const c = coreTexts.useText();
  const { toast } = useToast();
  const { date } = useDates();
  const store = useStore();
  const [pushes, reload] = useAtom(pushesAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const cancel = async (id: string) => {
    try {
      await store.get(operatorAtom)!.call(`/push_statuses/${id}`, { method: "DELETE" });
    } catch (e) {
      toast({ title: describeError(e, c), intent: "danger" });
    }
    reload();
  };
  const text = (payload?: string) => {
    const alert = readObject(payload ?? "")?.alert;
    return typeof alert === "string" ? alert : payload;
  };
  return (
    <>
    <LatestOnly rows={pushes.data} max={100} />
    <Loaded of={pushes} reload={reload}>
      {(rows) =>
        rows.length
          ? (
            <DataTable
              caption={t("sent")}
              captionHidden
              rows={rows}
              rowKey={(p) => p.objectId}
              columns={[
                {
                  key: "text",
                  header: t("pushText"),
                  render: (p) => (
                    <span className="stack">
                      <span className="wrap clamp">{text(p.payload)}</span>
                      {p.errorMessage ? <span className="bad">{p.errorMessage}</span> : null}
                    </span>
                  ),
                },
                { key: "status", header: t("status"), render: (p) => <StatusBadge status={p.status} /> },
                { key: "time", header: t("when"), render: (p) => date(p.pushTime) },
                { key: "sent", header: t("deliveredCount"), align: "end", render: (p) => p.numSent ?? 0 },
                { key: "failed", header: t("failedCount"), align: "end", render: (p) => p.numFailed ?? 0 },
                {
                  key: "actions",
                  header: "",
                  align: "end",
                  render: (p) => canWrite && p.status === "scheduled" ? <Button size="sm" onClick={() => void cancel(p.objectId)}>{t("cancelPush")}</Button> : null,
                },
              ]}
            />
          )
          : <EmptyState icon="paper-airplane" headingLevel={2} title={t("noPushes")} />}
    </Loaded>
    </>
  );
}

function Audiences() {
  const t = tools.useText();
  const { date } = useDates();
  const [audiences, reload] = useAtom(audiencesAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const open = useSetAtom(dialogAtom);
  return (
    <Loaded of={audiences} reload={reload}>
      {(rows) =>
        rows.length
          ? (
            <DataTable
              caption={t("audiences")}
              captionHidden
              rows={rows}
              rowKey={(a) => a.objectId}
              columns={[
                { key: "name", header: t("name"), render: (a) => a.name },
                { key: "query", header: t("query"), render: (a) => <code className="wrap clamp">{typeof a.query === "string" ? a.query : JSON.stringify(a.query)}</code> },
                { key: "used", header: t("timesUsed"), align: "end", render: (a) => a.timesUsed ?? 0 },
                { key: "last", header: t("lastUsed"), render: (a) => date(a.lastUsed) },
                {
                  key: "actions",
                  header: "",
                  align: "end",
                  render: (a) => canWrite
                    ? (
                      <span className="nowrap">
                        <IconButton size="sm" icon="pencil" label={`${t("edit")} ${a.name}`} onClick={() => open({ kind: "audience", audience: a })} />
                        <IconButton size="sm" icon="trash" label={`${t("remove")} ${a.name}`} onClick={() => open({ kind: "deleteAudience", audience: a })} />
                      </span>
                    )
                    : null,
                },
              ]}
            />
          )
          : <EmptyState icon="bell" headingLevel={2} title={t("noAudiences")} description={t("noAudiencesHint")} />}
    </Loaded>
  );
}
