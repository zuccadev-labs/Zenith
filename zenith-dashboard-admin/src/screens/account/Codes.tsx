import { type FormEvent, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { Alert, Badge, Button, CopyButton, DownloadTrigger, Field, Input, Modal, QRCode, SettingRow, SettingsSection, useToast } from "@zuccadev-labs/zuix/zui";
import { coreTexts } from "@core/i18n/core";
import { texts } from "../../i18n";
import { appAtom, zenithAtom } from "../../state";
import { Loaded } from "../../ui/Loaded";
import { useTask } from "../../ui/use-task";
import { codesAtom } from "./data";

function CodeForm({ error, busy, submit, label, danger, onSubmit }: {
  error?: string;
  busy: boolean;
  submit: string;
  label: string;
  danger?: boolean;
  onSubmit: (code: string) => void;
}) {
  const c = coreTexts.useText();
  const [code, setCode] = useState("");
  return (
    <form
      className="dash-form"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit(code.replace(/\s/g, ""));
      }}
    >
      {error ? <Alert tone="danger" role="alert">{error}</Alert> : null}
      <Field label={label} hint={c("codeHint")} required>
        <Input
          name="otp"
          mono
          inputMode="numeric"
          autoComplete="one-time-code"
          enterKeyHint="done"
          pattern="\s*(\d\s*){6}"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
      </Field>
      <Button type="submit" variant={danger ? "danger" : "primary"} loading={busy}>{submit}</Button>
    </form>
  );
}

/** The recovery codes, the only time they are seen. */
function Saved({ codes, done, doneLabel }: { codes: string[]; done: () => void; doneLabel: string }) {
  const t = texts.useText();
  const app = useAtomValue(appAtom)!;
  const text = codes.join("\n");
  return (
    <div className="dash-form">
      <p className="quiet">{t("saveCodesHint")}</p>
      <ul className="codes" role="list" aria-label={t("saveCodes")} translate="no">
        {codes.map((code) => <li key={code}>{code}</li>)}
      </ul>
      <div className="dash-row">
        <CopyButton value={text} label={t("copyCodes")} variant="secondary" size="md">{t("copyCodes")}</CopyButton>
        <DownloadTrigger fileName={`${app.slug}-recovery-codes.txt`} data={`${app.appName}\n\n${text}\n`} mimeType="text/plain">
          {t("downloadCodes")}
        </DownloadTrigger>
      </div>
      <Button variant="primary" onClick={done}>{doneLabel}</Button>
    </div>
  );
}

/** Turning on the second factor: scan, prove it works, save the recovery codes. */
export function TurnOn({ done, doneLabel }: { done: () => void; doneLabel: string }) {
  const t = texts.useText();
  const zenith = useAtomValue(zenithAtom)!;
  const [secret, setSecret] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const begin = useTask(async () => setSecret(await zenith.call("/account/mfa/totp/enroll", { method: "POST" })));
  const confirm = useTask(async (code: string) => {
    const answer = await zenith.call<{ recoveryCodes: string[] }>("/account/mfa/totp/confirm", { method: "POST", body: { code } });
    setCodes(answer.recoveryCodes);
  });
  if (codes) {
    return (
      <>
        <h2 className="step">{t("saveCodes")}</h2>
        <Saved codes={codes} done={done} doneLabel={doneLabel} />
      </>
    );
  }
  if (!secret) {
    return (
      <div className="dash-form">
        {begin.error ? <Alert tone="danger" role="alert">{begin.error}</Alert> : null}
        <Button variant="primary" loading={begin.busy} onClick={() => void begin.start()}>{t("begin")}</Button>
      </div>
    );
  }
  return (
    <div className="dash-form">
      <h2 className="step">{t("scan")}</h2>
      <p className="quiet">{t("scanHint")}</p>
      <div className="qr"><QRCode value={secret.otpauthUri} size={192} label={t("scanQr")} /></div>
      <p className="quiet">{t("byHand")}</p>
      <p className="dash-row">
        <code className="secret" translate="no">{secret.secret.replace(/(.{4})(?=.)/g, "$1 ")}</code>
        <CopyButton value={secret.secret} />
      </p>
      <CodeForm
        label={t("authenticatorCode")}
        submit={t("confirmCode")}
        error={confirm.error}
        busy={confirm.busy}
        onSubmit={(code) => void confirm.start(code)}
      />
    </div>
  );
}

export function CodesSection() {
  const t = texts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const state = useAtomValue(codesAtom);
  const reload = useSetAtom(codesAtom);
  const [open, setOpen] = useState<"on" | "off" | "renew" | null>(null);
  const [fresh, setFresh] = useState<string[] | null>(null);
  const close = () => {
    setOpen(null);
    setFresh(null);
    off.clear();
    renew.clear();
    reload();
  };
  const off = useTask(async (code: string) => {
    await zenith.call("/account/mfa/disable", { method: "POST", body: { code } });
    toast({ title: t("turnedOff"), intent: "success" });
    close();
  });
  const renew = useTask(async (code: string) => {
    const answer = await zenith.call<{ recoveryCodes: string[] }>("/account/mfa/recovery", { method: "POST", body: { code } });
    setFresh(answer.recoveryCodes);
  });
  return (
    <SettingsSection id="second-factor" title={t("codes")} description={t("codesHint")}>
      <Loaded of={state} reload={reload} rows={2}>
        {(mfa) =>
          !mfa?.available ? <p className="quiet empty">{t("codesUnavailable")}</p> : (
            <>
              <SettingRow
                label={<Badge tone={mfa.totp ? "success" : "neutral"}>{t(mfa.totp ? "codesOn" : "codesOff")}</Badge>}
                description={mfa.totp && mfa.required ? t("codesRequired") : undefined}
                control={mfa.totp
                  ? mfa.required ? undefined : <Button onClick={() => setOpen("off")}>{t("turnOff")}</Button>
                  : <Button variant="primary" onClick={() => setOpen("on")}>{t("turnOn")}</Button>}
              />
              {mfa.totp
                ? (
                  <SettingRow
                    label={t("recoveryLeft", { n: mfa.recoveryLeft })}
                    control={<Button onClick={() => setOpen("renew")}>{t("renewCodes")}</Button>}
                  />
                )
                : null}
            </>
          )}
      </Loaded>
      <Modal open={open === "on"} onOpenChange={(o) => o || close()} title={t("codes")} dismissible={false}>
        {open === "on" ? <TurnOn done={close} doneLabel={t("codesSaved")} /> : null}
      </Modal>
      <Modal open={open === "off"} onOpenChange={(o) => o || close()} title={t("turnOffTitle")} description={t("turnOffHint")}>
        {open === "off"
          ? <CodeForm danger label={t("authenticatorCode")} submit={t("turnOff")} error={off.error} busy={off.busy} onSubmit={(c) => void off.start(c)} />
          : null}
      </Modal>
      <Modal
        open={open === "renew"}
        onOpenChange={(o) => o || close()}
        title={t(fresh ? "saveCodes" : "renewTitle")}
        description={fresh ? undefined : t("renewHint")}
        dismissible={!fresh}
      >
        {fresh
          ? <Saved codes={fresh} done={close} doneLabel={t("codesSaved")} />
          : open === "renew"
          ? <CodeForm label={t("authenticatorCode")} submit={t("getCodes")} error={renew.error} busy={renew.busy} onSubmit={(c) => void renew.start(c)} />
          : null}
      </Modal>
    </SettingsSection>
  );
}
