/** Messages to the phones of whoever has the app. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useRef, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  DateInput,
  Field,
  Input,
  NativeSelect,
  Radio,
  RadioGroup,
  Textarea,
  useToast,
} from "@zuccadev-labs/zuix/zui";
import { ApiError } from "@core/api/client";
import { Ask } from "../books/Ask";
import { useMoment } from "../books/show";
import { fromLocal, toLocal } from "../content/FieldInput";
import { saying } from "../customers/show";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { ListTable } from "../ui/ListTable";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useQuickTask } from "../ui/use-task";
import { audiencesAtom, type Campaign, campaignsAtom, campaignsViewAtom, isConflict, mayAtom, PUSH } from "./data";
import { Nothing } from "./show";
import { engageTexts } from "./texts";

const STATES = ["scheduled", "pending", "running", "succeeded", "failed"] as const;
const TONES = { scheduled: "info", pending: "info", running: "info", succeeded: "success", failed: "danger" } as const;

/** Written first and reviewed after, with how many phones it reaches: it cannot be taken back. */
function NewCampaign({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const t = engageTexts.useText();
  const moment = useMoment();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const audiences = useAtomValue(audiencesAtom);
  const reloadAudiences = useSetAtom(audiencesAtom);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [to, setTo] = useState("everyone");
  const [audience, setAudience] = useState("");
  const [when, setWhen] = useState("now");
  const [at, setAt] = useState("");
  const [tried, setTried] = useState(false);
  const [devices, setDevices] = useState<number | null>(null);
  // The same one however many times it is sent: Zenith takes it once.
  const requestId = useRef(crypto.randomUUID());
  const target = to === "everyone" ? { everyone: true } : { audienceId: audience };
  const badDate = when === "later" && (!at || at <= toLocal(new Date().toISOString()));
  const good = !!message.trim() && (to === "everyone" || !!audience) && !badDate;
  const sendAt = when === "later" ? fromLocal(at)! : undefined;
  if (devices !== null) {
    return (
      <Ask
        key="review"
        title={sendAt ? t("laterTitle") : t("sendTitle", { n: devices })}
        hint={sendAt ? `${t("laterHint", { date: moment(sendAt) })} ${t("reach", { n: devices })}.` : t("sendHint")}
        action={t(sendAt ? "schedule" : "send")}
        onClose={() => setDevices(null)}
        run={async () => {
          try {
            await zenith.call(PUSH, {
              method: "POST",
              body: { ...target, message: message.trim(), ...(title.trim() ? { title: title.trim() } : {}), ...(sendAt ? { sendAt } : {}), requestId: requestId.current },
            });
          } catch (e) {
            if (isConflict(e)) throw new Error(t("alreadySent"));
            if (e instanceof ApiError && e.status === 503) throw new Error(`${t("noDelivery")}. ${t("noDeliveryHint")}`);
            throw e;
          }
          toast({ title: t(sendAt ? "scheduled" : "sent"), intent: "success" });
          onDone();
        }}
      >
        <blockquote className="phone">
          {title.trim() ? <strong>{title.trim()}</strong> : null}
          <span>{message.trim()}</span>
        </blockquote>
      </Ask>
    );
  }
  return (
    <Ask
      size="md"
      title={t("newCampaign")}
      hint={t("newCampaignHint")}
      action={t("next")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!good) return;
        const { devices } = await zenith.call<{ devices: number }>(`${PUSH}/reach`, {
          query: to === "everyone" ? { everyone: 1 } : { audienceId: audience },
        });
        if (!devices && !sendAt) throw new Error(t("nobodyThere"));
        setDevices(devices);
      }}
    >
      <Field label={t("title")} hint={t("titleHint")}>
        <Input name="title" maxLength={200} autoComplete="off" value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label={t("message")} required error={tried && !message.trim() ? t("required") : undefined}>
        <Textarea name="message" rows={3} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} />
      </Field>
      <fieldset className="choice">
        <legend>{t("to")}</legend>
        <RadioGroup aria-label={t("to")} value={to} onValueChange={setTo}>
          <Radio value="everyone">{t("everyone")}</Radio>
          <Radio value="audience">{t("audience")}</Radio>
        </RadioGroup>
        {to === "audience"
          ? (
            <Loaded of={audiences} reload={reloadAudiences} rows={1}>
              {({ results }) =>
                results.length
                  ? (
                    <Field label={t("audience")} required error={tried && !audience ? t("chooseThis") : undefined}>
                      <NativeSelect
                        name="audience"
                        value={audience}
                        onChange={(e) => setAudience(e.target.value)}
                        options={[{ value: "", label: t("chooseAudience") }, ...results.map((a) => ({ value: a.objectId, label: a.name }))]}
                      />
                    </Field>
                  )
                  : <p className="quiet">{t("noAudiences")}</p>}
            </Loaded>
          )
          : null}
      </fieldset>
      <fieldset className="choice">
        <legend>{t("when_")}</legend>
        <RadioGroup aria-label={t("when_")} value={when} onValueChange={setWhen}>
          <Radio value="now">{t("now")}</Radio>
          <Radio value="later">{t("later")}</Radio>
        </RadioGroup>
        {when === "later"
          ? (
            <Field label={t("sendOn")} required error={tried && badDate ? t("badDate") : undefined}>
              <DateInput type="datetime-local" name="sendAt" value={at} onChange={(e) => setAt(e.target.value)} />
            </Field>
          )
          : null}
      </fieldset>
    </Ask>
  );
}

export default function CampaignsPage() {
  const t = engageTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const moment = useMoment();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayAtom);
  const [view, setView] = useAtom(campaignsViewAtom);
  const list = useAtomValue(campaignsAtom);
  const reload = useSetAtom(campaignsAtom);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  const [writing, setWriting] = useState(false);
  const [leaving, setLeaving] = useState<Campaign | null>(null);
  const cancel = useQuickTask(async (p: Campaign) => {
    try {
      await saying(zenith.call(`${PUSH}/${encodeURIComponent(p.objectId)}`, { method: "DELETE" }), { 409: t("tooLate") });
      toast({ title: t("cancelled"), intent: "success" });
    } finally {
      reload();
    }
  });
  const off = list.data?.available === false;
  return (
    <Screen
      wide
      title={c("campaigns")}
      actions={may.send && list.data && !off ? <Button variant="primary" icon="plus" onClick={() => setWriting(true)}>{t("newCampaign")}</Button> : undefined}
    >
      <div className="stack">
        {off ? <Alert tone="warning" title={t("noDelivery")}>{t("noDeliveryHint")}</Alert> : null}
        <search className="filters">
          <Field label={t("status")}>
            <NativeSelect
              name="status"
              value={view.status}
              onChange={(e) => setView({ status: e.target.value })}
              options={[{ value: "", label: t("any") }, ...STATES.map((s) => ({ value: s, label: t(`c_${s}`) }))]}
            />
          </Field>
        </search>
        <ListTable
          list={list}
          reload={reload}
          page={view.page}
          onPage={goTo}
          caption={c("campaigns")}
          rowKey={(p) => p.objectId}
          empty={
            <Nothing
              filtered={!!view.status}
              clear={() => setView({ status: "" })}
              icon="paper-airplane"
              title={t("noCampaigns")}
              hint={t("noCampaignsHint")}
            />
          }
          columns={[
            {
              key: "message",
              header: t("message"),
              pinned: "start",
              render: (p) => (
                <span className="book__about">
                  {p.title ? <strong>{p.title}</strong> : null}
                  <span className={p.title ? "quiet under" : undefined}>{p.message}</span>
                </span>
              ),
            },
            {
              key: "status",
              header: t("status"),
              render: (p) => (
                <>
                  <Badge tone={TONES[p.status]}>{t(`c_${p.status}`)}</Badge>
                  {p.errorMessage ? <span className="quiet under">{p.errorMessage}</span> : null}
                </>
              ),
            },
            { key: "to", header: t("to"), render: (p) => p.to === "everyone" ? t("everyone") : p.to === "audience" ? p.audience ?? t("audienceGone") : t("fromApp") },
            { key: "out", header: t("goesOut"), render: (p) => <span className="figure">{moment(p.pushTime)}</span> },
            {
              key: "delivered",
              header: t("delivered"),
              align: "end",
              render: (p) =>
                p.status === "scheduled" || p.status === "pending" ? null : (
                  <span className="figure">
                    {t("deliveredOf", { ok: f.number(p.numSent), all: f.number(p.count) })}
                    {p.numFailed ? <span className="quiet under">{t("notDelivered", { n: p.numFailed })}</span> : null}
                  </span>
                ),
            },
            ...(may.send
              ? [{
                key: "do",
                header: <span className="z-sr-only">{t("actions")}</span>,
                align: "end" as const,
                render: (p: Campaign) =>
                  p.status === "scheduled"
                    ? <Button size="sm" aria-label={`${t("cancelIt")}: ${p.title || p.message}`} onClick={() => setLeaving(p)}>{t("cancelIt")}</Button>
                    : null,
              }]
              : []),
          ]}
        />
      </div>
      {writing ? <NewCampaign onClose={() => setWriting(false)} onDone={() => (setWriting(false), reload())} /> : null}
      <ConfirmDialog
        open={!!leaving}
        onOpenChange={(o) => o || setLeaving(null)}
        intent="danger"
        title={t("cancelTitle")}
        description={t("cancelHint", { text: leaving?.title || leaving?.message || "" })}
        confirmLabel={t("cancelIt")}
        cancelLabel={t("keepIt")}
        onConfirm={() => leaving && void cancel.start(leaving)}
      />
    </Screen>
  );
}
