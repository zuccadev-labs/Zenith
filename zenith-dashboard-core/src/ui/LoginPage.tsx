import { useSetAtom } from "jotai";
import { type FormEvent, useState } from "react";
import { Alert, Button, Field, Input, PasswordInput } from "@zuccadev-labs/zuix/zui";
import { AuthLayout } from "@zuccadev-labs/zuix/zout";
import { ApiError, signIn } from "../api/client";
import { coreTexts } from "../i18n/core";
import { sessionStateAtom } from "../state/session";
import { Brand } from "./Brand";
import { PreferenceButtons } from "./PreferenceButtons";
import { useAction } from "./use-action";

export function LoginPage({ name }: { name: string }) {
  const t = coreTexts.useText();
  const setSession = useSetAtom(sessionStateAtom);
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [step, setStep] = useState<"password" | "code">("password");
  const action = useAction(async () => {
    try {
      const session = await signIn(user.trim(), password, step === "code" ? otp.trim() : undefined);
      // The page of someone signed in may show the media of the hosts its apps allow: ask for that page.
      if (session.apps.some((a) => a.mediaHosts.length || a.actionHosts.length)) return location.reload();
      setSession({ status: "signedIn", session });
    } catch (e) {
      if (!(e instanceof ApiError) || e.reason !== "mfa_required") {
        setOtp("");
        throw e;
      }
      setStep("code");
    }
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action.start();
  };
  return (
    <AuthLayout
      brand={<Brand name={name} />}
      title={t("signIn")}
      description={step === "code" ? undefined : t("signInHint")}
      footer={<PreferenceButtons />}
    >
      <form className="dash-form" onSubmit={submit}>
        {action.error ? <Alert tone="danger" role="alert">{action.error}</Alert> : null}
        {step === "password"
          ? (
            <>
              <Field label={t("user")} required>
                <Input
                  name="username"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoFocus
                  value={user}
                  onChange={(e) => setUser(e.target.value)}
                />
              </Field>
              <Field label={t("password")} required>
                <PasswordInput name="password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </Field>
              <Button type="submit" variant="primary" fullWidth loading={action.busy}>{t("signIn")}</Button>
            </>
          )
          : (
            <>
              <Field label={t("code")} hint={t("codeHint")} required>
                <Input
                  key="otp"
                  name="otp"
                  mono
                  autoFocus
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="\s*(\d\s*){6}"
                  value={otp}
                  onChange={(e) => setOtp(e.target.value)}
                />
              </Field>
              <Button type="submit" variant="primary" fullWidth loading={action.busy}>{t("verify")}</Button>
              <Button
                variant="ghost"
                fullWidth
                onClick={() => {
                  setStep("password");
                  setOtp("");
                  action.clear();
                }}
              >
                {t("back")}
              </Button>
            </>
          )}
      </form>
    </AuthLayout>
  );
}
