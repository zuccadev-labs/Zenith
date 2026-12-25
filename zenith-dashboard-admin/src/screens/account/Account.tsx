import { useAtomValue, useSetAtom } from "jotai";
import { type FormEvent, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  ConfirmDialog,
  DescriptionList,
  Field,
  PasswordInput,
  RelativeTime,
  SettingRow,
  SettingsSection,
  useToast,
} from "@zuccadev-labs/zuix/zui";
import { ApiError } from "@core/api/client";
import { dateOf, useFormat } from "../../format";
import { known, texts } from "../../i18n";
import { canUsePasskeys, createKey, forgetKey } from "../../passkeys";
import type { KeyOptions } from "../../api";
import { meAtom, zenithAtom } from "../../state";
import { Loaded } from "../../ui/Loaded";
import { Screen } from "../../ui/Screen";
import { useQuickTask, useTask } from "../../ui/use-task";
import { CodesSection } from "./Codes";
import { openSessionsAtom, type OpenSession, type Passkey, passkeysAtom, profileAtom } from "./data";

function Profile() {
  const t = texts.useText();
  const state = useAtomValue(profileAtom);
  const reload = useSetAtom(profileAtom);
  const roles = useAtomValue(meAtom)?.roles;
  return (
    <SettingsSection id="profile" title={t("profile")} description={t("profileHint")}>
      <Loaded of={state} reload={reload}>
        {(me) => (
          <DescriptionList
            divided
            items={[
              { term: t("username"), description: <span translate="no">{me?.username}</span> },
              { term: t("email"), description: me?.email ? <span translate="no">{me.email}</span> : t("noEmail") },
              ...(roles
                ? [{ term: t("roles"), description: roles.map((r) => known(t, "role", r)).join(", ") || t("noRoles") }]
                : []),
            ]}
          />
        )}
      </Loaded>
    </SettingsSection>
  );
}

function Password() {
  const t = texts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const reloadSessions = useSetAtom(openSessionsAtom);
  const username = useAtomValue(profileAtom).data?.username ?? "";
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const change = useTask(async () => {
    await zenith.call("/account/password", { method: "POST", body: { currentPassword: current, password: next } });
    setCurrent("");
    setNext("");
    toast({ title: t("passwordChanged"), intent: "success" });
    reloadSessions();
  });
  return (
    <SettingsSection id="password" title={t("password")} description={t("passwordHint")}>
      <form
        className="dash-form form"
        method="post"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void change.start();
        }}
      >
        {change.error ? <Alert tone="danger" role="alert">{change.error}</Alert> : null}
        {/* Tells a password manager whose password this is. */}
        <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
        <Field label={t("currentPassword")} required>
          <PasswordInput autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label={t("newPassword")} required>
          <PasswordInput autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
        <div><Button type="submit" loading={change.busy}>{t("changePassword")}</Button></div>
      </form>
    </SettingsSection>
  );
}

function Passkeys() {
  const t = texts.useText();
  const f = useFormat();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const state = useAtomValue(passkeysAtom);
  const reload = useSetAtom(passkeysAtom);
  const [leaving, setLeaving] = useState<Passkey | null>(null);
  const [name, setName] = useState("");
  const add = useTask(async () => {
    const asked = await zenith.call<KeyOptions>("/account/passkeys/register/options", { method: "POST" });
    const answer = await createKey(asked);
    try {
      await zenith.call("/account/passkeys/register/verify", { method: "POST", body: answer });
    } catch (e) {
      // The device keeps a passkey that Zenith did not take: its manager is told to drop it.
      await forgetKey((asked.options.rp as { id?: string } | undefined)?.id, answer.response);
      throw e;
    }
    toast({ title: t("passkeyAdded"), intent: "success" });
    reload();
  });
  const remove = useQuickTask(async (key: Passkey) => {
    try {
      await zenith.call(`/account/passkeys/${encodeURIComponent(key.id)}`, { method: "DELETE" });
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) return void toast({ title: t("onlyWay"), intent: "danger" });
      throw e;
    }
    toast({ title: t("passkeyRemoved"), intent: "success" });
    reload();
  });
  // This Zenith does not take passkeys: nothing to manage.
  if (state.data === null) return null;
  const browser = canUsePasskeys();
  return (
    <SettingsSection
      id="passkeys"
      title={t("passkeys")}
      description={t("passkeysHint")}
      footer={browser
        ? <Button icon="finger-print" loading={add.busy} onClick={() => void add.start()}>{t("addPasskey")}</Button>
        : <span className="quiet">{t("passkeysNoBrowser")}</span>}
    >
      {add.error ? <Alert tone="danger" role="alert">{add.error}</Alert> : null}
      <Loaded of={state} reload={reload} rows={2}>
        {(data) =>
          data?.results.length
            ? data.results.map((key) => {
              const label = key.name || t("passkeyNamed");
              const created = f.day(key.createdAt);
              return (
                <SettingRow
                  key={key.id}
                  label={label}
                  description={dateOf(key.lastUsedAt)
                    ? t("passkeyUsed", { created, used: f.day(key.lastUsedAt) })
                    : t("passkeyDates", { created })}
                  control={
                    <Button
                      aria-label={t("deleteNamed", { name: label })}
                      onClick={() => {
                        setName(label);
                        setLeaving(key);
                      }}
                    >
                      {t("remove")}
                    </Button>
                  }
                />
              );
            })
            : <p className="quiet empty">{t("noPasskeys")}</p>}
      </Loaded>
      <ConfirmDialog
        open={!!leaving}
        onOpenChange={(o) => o || setLeaving(null)}
        intent="danger"
        title={t("removePasskey")}
        description={t("removePasskeyHint", { name })}
        confirmLabel={t("remove")}
        cancelLabel={t("cancel")}
        onConfirm={() => leaving && void remove.start(leaving)}
      />
    </SettingsSection>
  );
}

function Sessions() {
  const t = texts.useText();
  const f = useFormat();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const state = useAtomValue(openSessionsAtom);
  const reload = useSetAtom(openSessionsAtom);
  const [closing, setClosing] = useState<OpenSession | "others" | null>(null);
  const close = useQuickTask(async (which: OpenSession | "others") => {
    if (which === "others") await zenith.call("/account/sessions/revoke-others", { method: "POST" });
    else await zenith.call(`/account/sessions/${encodeURIComponent(which.sid)}`, { method: "DELETE" });
    toast({ title: t(which === "others" ? "othersClosed" : "sessionClosed"), intent: "success" });
    reload();
  });
  if (state.data === null) return null;
  const others = (state.data?.results.length ?? 0) > 1;
  const how = (amr: string[] = []) =>
    t(
      amr.some((m) => /webauthn|passkey|hwk|swk/.test(m)) && !amr.includes("pwd")
        ? "sessionPasskey"
        : amr.some((m) => /otp|mfa|recovery/.test(m))
        ? "sessionCode"
        : amr.includes("pwd")
        ? "sessionPassword"
        : "sessionOther",
    );
  return (
    <SettingsSection
      id="sessions"
      title={t("sessions")}
      description={t("sessionsHint")}
      footer={others ? <Button onClick={() => setClosing("others")}>{t("closeOthers")}</Button> : undefined}
    >
      <Loaded of={state} reload={reload}>
        {(data) =>
          data!.results.map((s) => {
            const seen = dateOf(s.lastSeenAt);
            return (
              <SettingRow
                key={s.sid}
                label={how(s.amr)}
                description={
                  <>
                    {t("sessionDates", { opened: f.day(s.createdAt) })}{" "}
                    {seen ? <RelativeTime value={seen} locale={f.locale} /> : null}
                  </>
                }
                control={s.current
                  ? <Badge tone="success">{t("thisSession")}</Badge>
                  : <Button onClick={() => setClosing(s)}>{t("close")}</Button>}
              />
            );
          })}
      </Loaded>
      <ConfirmDialog
        open={!!closing}
        onOpenChange={(o) => o || setClosing(null)}
        intent="danger"
        title={t(closing === "others" ? "closeOthersTitle" : "closeSession")}
        description={t(closing === "others" ? "closeOthersHint" : "closeSessionHint")}
        confirmLabel={t("close")}
        cancelLabel={t("cancel")}
        onConfirm={() => closing && void close.start(closing)}
      />
    </SettingsSection>
  );
}

export default function Account() {
  const t = texts.useText();
  return (
    <Screen title={t("account")}>
      <div className="account">
        <Profile />
        <Password />
        <CodesSection />
        <Passkeys />
        <Sessions />
      </div>
    </Screen>
  );
}
