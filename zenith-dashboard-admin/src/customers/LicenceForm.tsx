/** Gives a licence to a customer, or changes the one it has. */
import { useAtomValue } from "jotai";
import { type FormEvent, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Alert, Button, Combobox, DateInput, Drawer, Field, Input, NativeSelect, Switch, useToast } from "@zuccadev-labs/zuix/zui";
import { dateOf, useFormat, type When } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { Figure } from "../ui/Figure";
import { useTask } from "../ui/use-task";
import { allowsAtom, LICENCES, type Licence, type LicencesPage, type MicroApp, nameOfApp, OVER, payersAtom } from "./data";
import { useLimits } from "./Limits";
import { CustomerPicker } from "./show";
import { customerTexts } from "./texts";

/** The day a date is, for the control that asks for it. */
const dayOf = (when: When): string => {
  const d = dateOf(when);
  return d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : "";
};

export function LicenceForm({ apps, licence, customer, onClose, onDone }: {
  apps: MicroApp[];
  /** The one to change; without it, a new one. */
  licence?: Licence;
  /** Whose it is, when that is already known. */
  customer?: { id: string; name: string };
  onClose: () => void;
  onDone: () => void;
}) {
  const t = customerTexts.useText();
  const c = texts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const allows = useAtomValue(allowsAtom);
  const id = useId();
  const element = useRef<HTMLFormElement>(null);
  const [who, setWho] = useState(customer ?? { id: "", name: "" });
  const [appId, setAppId] = useState(licence?.app ?? apps[0]!.id);
  const app = apps.find((a) => a.id === appId);
  const plans = Object.keys(app?.plans ?? {});
  const [chosen, setPlan] = useState<string | null>(licence?.plan ?? null);
  const plan = chosen ?? plans[0] ?? "";
  const [from, setFrom] = useState(dayOf(licence?.startsAt));
  const [until, setUntil] = useState(dayOf(licence?.expiresAt));
  const f = useFormat();
  const [grace, setGrace] = useState<number | null>(licence?.graceDays || null);
  const [payer, setPayer] = useState<string | null>(licence?.subscriptionId ?? null);
  const payers = useAtomValue(payersAtom).data;
  const subscriptions = (payers?.results ?? []).filter((s) => s.subscriptionId === payer || !OVER.includes(s.status)).map((s) => ({
    value: s.subscriptionId,
    label: [
      (s.userId && payers?.names[s.userId]) || t("unknownPerson"),
      s.currentPeriodEnd ? t(s.cancelAtPeriodEnd || OVER.includes(s.status) ? "ends" : "renews", { date: f.day(s.currentPeriodEnd) }) : null,
    ].filter(Boolean).join(". "),
  }));
  const [unlimited, setUnlimited] = useState(licence?.unlimited === true);
  const [tried, setTried] = useState(false);
  const limits = useLimits({ app, base: app?.plans[plan] ?? {}, start: licence?.limits ?? {}, lift: allows.plans, from: "asPlan" });
  const badDates = !payer && !!from && !!until && until < from;
  const badGrace = grace !== null && (!Number.isInteger(grace) || grace > 90);

  const save = useTask(async () => {
    // From the start of the first day to the end of the last, where the person is.
    const day = (text: string, time: string) => (text ? new Date(`${text}T${time}`).toISOString() : null);
    const body = {
      plan,
      limits: limits.value(),
      // Only when it changes: taking the limits away asks for a permission of its own.
      ...(unlimited !== (licence?.unlimited === true) ? { unlimited } : {}),
      ...(!licence || from !== dayOf(licence.startsAt) ? { startsAt: day(from, "00:00:00") } : {}),
      // Paid by a subscription, its end is not said here.
      ...(!payer && (!licence || until !== dayOf(licence.expiresAt)) ? { expiresAt: day(until, "23:59:59") } : {}),
      ...(grace !== (licence?.graceDays || null) ? { graceDays: grace } : {}),
      ...(payer !== (licence?.subscriptionId ?? null) ? { subscriptionId: payer } : {}),
    };
    if (licence) {
      await zenith.call(`${LICENCES}/${encodeURIComponent(licence.objectId)}`, { method: "PUT", body });
      toast({ title: t("saved"), intent: "success" });
    } else {
      const { results } = await zenith.call<LicencesPage>(LICENCES, { query: { tenantId: who.id, app: appId } });
      if (results.some((l) => l.status !== "revoked")) throw new Error(t("has", { app: nameOfApp(apps, appId) }));
      await zenith.call(LICENCES, { method: "POST", body: { tenantId: who.id, app: appId, ...body } });
      toast({ title: t("given", { name: who.name }), intent: "success" });
    }
    onDone();
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    let right = false;
    flushSync(() => {
      setTried(true);
      right = limits.check() || unlimited;
    });
    if (right && who.id && plan.trim() && !badDates && !badGrace) return void save.start();
    element.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  };
  return (
    <Drawer
      open
      onOpenChange={(open) => open || save.busy || onClose()}
      size="md"
      title={licence ? t("licenceOf", { app: nameOfApp(apps, appId), name: who.name }) : t("newLicence")}
      description={t(licence ? "changeLicenceHint" : "licenceHint")}
      footer={
        <div className="dash-row">
          <Button type="submit" form={id} variant="primary" loading={save.busy}>{t(licence ? "save" : "give")}</Button>
          <Button variant="ghost" disabled={save.busy} onClick={onClose}>{c("cancel")}</Button>
        </div>
      }
    >
      <form id={id} ref={element} className="dash-form" onSubmit={submit} noValidate>
        {save.error ? <Alert tone="danger" role="alert">{save.error}</Alert> : null}
        {licence || customer ? null : (
          <Field label={t("customer")} required error={tried && !who.id ? t("requiredField") : undefined}>
            <CustomerPicker
              value={who.id || null}
              label={who.name}
              onChange={(found, name) => {
                setWho({ id: found ?? "", name });
                save.clear();
              }}
            />
          </Field>
        )}
        {licence || apps.length === 1 ? null : (
          <Field label={t("app")} required>
            <NativeSelect
              block
              name="app"
              value={appId}
              onChange={(e) => {
                setAppId(e.target.value);
                setPlan(null);
              }}
              options={apps.map((a) => ({ value: a.id, label: a.name ?? a.id }))}
            />
          </Field>
        )}
        <Field label={t("plan")} required error={tried && !plan.trim() ? t("requiredField") : undefined}>
          {plans.length
            ? (
              <NativeSelect
                block
                name="plan"
                value={plan}
                onChange={(e) => setPlan(e.target.value)}
                options={(plans.includes(plan) ? plans : [plan, ...plans]).map((p) => ({ value: p, label: p }))}
              />
            )
            : <Input name="plan" maxLength={64} autoComplete="off" value={plan} onChange={(e) => setPlan(e.target.value)} />}
        </Field>
        <Field label={t("from")} hint={t("fromHint")}>
          <DateInput type="date" name="from" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        {payer || (allows.readSubscriptions && subscriptions.length)
          ? (
            <Field label={t("paidBy")} hint={t("paidByHint")}>
              <Combobox
                name="subscriptionId"
                value={payer}
                options={payer && !subscriptions.some((s) => s.value === payer) ? [{ value: payer, label: payer }, ...subscriptions] : subscriptions}
                onValueChange={(id) => {
                  setPayer(id);
                  save.clear();
                }}
                placeholder={t("choosePayer")}
                emptyText={t("noPayer")}
                clearable
              />
            </Field>
          )
          : null}
        {payer ? null : (
          <Field label={t("until")} hint={t("untilHint")} error={tried && badDates ? t("badDates") : undefined}>
            <DateInput type="date" name="until" value={until} onChange={(e) => setUntil(e.target.value)} />
          </Field>
        )}
        <Field label={t("graceDays")} hint={t("graceHint")} error={tried && badGrace ? t("badGrace") : undefined}>
          <Figure kind="whole" name="graceDays" value={grace} onChange={setGrace} invalid={tried && badGrace} />
        </Field>
        {allows.plans || unlimited
          ? (
            <Switch
              description={t("unlimitedHint")}
              checked={unlimited}
              disabled={!allows.plans}
              onCheckedChange={setUnlimited}
            >
              {t("unlimited")}
            </Switch>
          )
          : null}
        {unlimited ? null : limits.fields}
      </form>
    </Drawer>
  );
}
