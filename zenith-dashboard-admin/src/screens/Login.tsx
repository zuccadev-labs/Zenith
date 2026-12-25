import { atom, useAtom, useAtomValue, useSetAtom } from "jotai";
import { type FormEvent, type ReactNode, useEffect, useId, useState } from "react";
import { Link } from "react-router";
import { Alert, Button, Divider, Field, Input, PasswordInput } from "@zuccadev-labs/zuix/zui";
import { AuthLayout } from "@zuccadev-labs/zuix/zout";
import { ApiError } from "@core/api/client";
import { coreTexts } from "@core/i18n/core";
import { useCaptcha } from "@core/ui/captcha";
import { Brand } from "@core/ui/Brand";
import { PreferenceButtons } from "@core/ui/PreferenceButtons";
import {
  type AppInfo,
  captchaPage,
  passkeyOptions,
  passSecondFactor,
  type Proof,
  type SecondFactor,
  secondFactorKey,
  type Session,
  signIn,
  signInWithPasskey,
  takesPasskeys,
} from "../api";
import { texts } from "../i18n";
import { askForKey, canUsePasskeys, forgetKey } from "../passkeys";
import { appsAtom, sessionStateAtom } from "../state";
import { useTask } from "../ui/use-task";
import { useTitle } from "../ui/Screen";

/** Which apps take passkeys, once asked. */
const passkeysAtom = atom<Record<string, boolean>>({});

function usePasskeys(slug: string): boolean {
  const [known, setKnown] = useAtom(passkeysAtom);
  const asked = slug in known;
  useEffect(() => {
    if (asked || !canUsePasskeys()) return;
    const stop = new AbortController();
    takesPasskeys(slug, stop.signal).then(
      (yes) => setKnown((k) => ({ ...k, [slug]: yes })),
      // Without an answer there is still the password.
      () => {},
    );
    return () => stop.abort();
  }, [slug, asked, setKnown]);
  return !!known[slug];
}

export function LoginPage({ app, ended }: { app: AppInfo; ended?: boolean }) {
  const t = texts.useText();
  const setState = useSetAtom(sessionStateAtom);
  const apps = useAtomValue(appsAtom).data ?? [];
  const [second, setSecond] = useState<SecondFactor | null>(null);
  const done = (session: Session) => setState({ status: "signedIn", session });
  useTitle(t(second ? "secondFactor" : "signInTo", { app: app.appName }), app.appName);
  return (
    <AuthLayout
      variant="split"
      brand={<Brand name="Zenith Admin" />}
      title={second ? t("secondFactor") : t("signInTo", { app: app.appName })}
      description={<span id="login-hint">{t(second ? "secondFactorHint" : "signInHint")}</span>}
      media={
        <div className="cover">
          <p className="cover__name" translate="no">{app.appName}</p>
          <p className="cover__line">{t("tagline")}</p>
        </div>
      }
      footer={
        <span className="foot">
          <PreferenceButtons />
          {apps.length > 1 ? <Link to="/apps" className="z-link">{t("changeApp")}</Link> : null}
        </span>
      }
    >
      {second
        ? <SecondStep slug={app.slug} factor={second} done={done} restart={() => setSecond(null)} />
        : <FirstStep slug={app.slug} ended={ended} done={done} more={setSecond} />}
    </AuthLayout>
  );
}

function Form({ error, onSubmit, children }: { error?: string; onSubmit: () => void; children: ReactNode }) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit();
  };
  return (
    <form className="dash-form" method="post" onSubmit={submit}>
      {error ? <Alert tone="danger" role="alert">{error}</Alert> : null}
      {children}
    </form>
  );
}

function FirstStep({ slug, ended, done, more }: {
  slug: string;
  ended?: boolean;
  done: (session: Session) => void;
  more: (factor: SecondFactor) => void;
}) {
  const t = texts.useText();
  const c = coreTexts.useText();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const passkeys = usePasskeys(slug);
  const captcha = useCaptcha(captchaPage(slug));
  const enter = useTask(async () => {
    try {
      const answer = await signIn(slug, username.trim(), password, captcha.answer);
      if ("ticket" in answer) more(answer);
      else done(answer);
    } catch (e) {
      if (!captcha.after(e)) throw e;
    }
  });
  const key = useTask(async () => {
    const asked = await passkeyOptions(slug);
    const answer = await askForKey(asked);
    try {
      done(await signInWithPasskey(slug, answer));
    } catch (e) {
      if (e instanceof ApiError && e.reason === "bad_passkey") await forgetKey(asked.options.rpId, answer.response);
      throw e;
    }
  });
  return (
    <>
      <Form
        error={enter.error ?? key.error}
        onSubmit={() => {
          key.clear();
          void enter.start();
        }}
      >
        {ended && !enter.error && !key.error ? <Alert tone="info">{t("sessionEnded")}</Alert> : null}
        <Field label={t("username")} required>
          <Input
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="next"
            autoFocus
            aria-describedby="login-hint"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
        </Field>
        <Field label={c("password")} required>
          <PasswordInput
            name="password"
            autoComplete="current-password"
            enterKeyHint="go"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        {captcha.field}
        <Button type="submit" variant="primary" fullWidth loading={enter.busy} disabled={captcha.waiting}>{c("signIn")}</Button>
      </Form>
      {passkeys
        ? (
          <>
            <Divider>{t("or")}</Divider>
            <Button
              fullWidth
              icon="finger-print"
              loading={key.busy}
              onClick={() => {
                enter.clear();
                void key.start();
              }}
            >
              {t("withPasskey")}
            </Button>
          </>
        )
        : null}
    </>
  );
}

type Way = "totp" | "recovery" | "webauthn";

function SecondStep({ slug, factor, done, restart }: {
  slug: string;
  factor: SecondFactor;
  done: (session: Session) => void;
  restart: () => void;
}) {
  const t = texts.useText();
  const c = coreTexts.useText();
  const id = useId();
  const ways = factor.methods.filter((m): m is Way =>
    m === "totp" || m === "recovery" || (m === "webauthn" && canUsePasskeys())
  );
  const [way, setWay] = useState<Way>(ways.includes("totp") ? "totp" : ways[0] ?? "totp");
  const [code, setCode] = useState("");
  const pass = useTask(async () => {
    const proof: Proof = way === "webauthn"
      ? { webauthn: await askForKey(await secondFactorKey(slug, factor.ticket)) }
      : way === "recovery"
      ? { recoveryCode: code.trim() }
      : { code: code.replace(/\s/g, "") };
    try {
      done(await passSecondFactor(slug, factor.ticket, proof));
    } catch (e) {
      setCode("");
      throw e;
    }
  });
  const change = (to: Way) => {
    setWay(to);
    setCode("");
    pass.clear();
  };
  const other = { totp: t("useApp"), recovery: t("useRecovery"), webauthn: t("useKey") };
  return (
    <Form error={pass.error} onSubmit={() => void pass.start()}>
      {way === "webauthn"
        ? <Button type="submit" variant="primary" fullWidth icon="finger-print" loading={pass.busy}>{t("useKey")}</Button>
        : (
          <>
            <Field
              key={way}
              label={way === "totp" ? t("authenticatorCode") : t("recoveryCode")}
              hint={way === "totp" ? c("codeHint") : t("recoveryHint")}
              required
            >
              <Input
                id={id}
                name={way === "totp" ? "otp" : "recovery"}
                mono
                autoFocus
                inputMode={way === "totp" ? "numeric" : "text"}
                autoComplete={way === "totp" ? "one-time-code" : "off"}
                autoCapitalize="none"
                spellCheck={false}
                enterKeyHint="done"
                pattern={way === "totp" ? "\\s*(\\d\\s*){6}" : undefined}
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </Field>
            <Button type="submit" variant="primary" fullWidth loading={pass.busy}>{c("verify")}</Button>
          </>
        )}
      <div className="ways">
        {ways.filter((w) => w !== way).map((w) => (
          <Button key={w} variant="ghost" fullWidth onClick={() => change(w)}>{other[w]}</Button>
        ))}
        <Button variant="ghost" fullWidth onClick={restart}>{t("startAgain")}</Button>
      </div>
    </Form>
  );
}
