import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Field, Input, PasswordInput } from "@zuccadev-labs/zuix/zui";
import { ApiError } from "@core/api/client";
import { sessionStateAtom } from "@core/state/session";
import { useCaptcha } from "@core/ui/captcha";
import { useAction } from "@core/ui/use-action";
import { texts } from "../../../i18n";
import { dialogAtom, zenithAtom } from "../../../state";
import { FormModal } from "./FormModal";

/** Signs in to Zenith as one of its users, to see what they see. */
export function BrowseAsDialog() {
  const t = texts.useText();
  const zenith = useAtomValue(zenithAtom)!;
  const [state, setState] = useAtom(sessionStateAtom);
  const close = useSetAtom(dialogAtom);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [mfaToken, setMfaToken] = useState<string>();
  const captcha = useCaptcha(zenith.captchaPage);
  const start = useAction(async () => {
    try {
      const browsingAs = await zenith.browseAs(mfaToken ? { mfaToken, code: code.trim() } : { username: username.trim(), password, captcha: captcha.answer });
      if (state.status === "signedIn") setState({ ...state, session: { ...state.session, browsingAs } });
      close(null);
    } catch (e) {
      const token = e instanceof ApiError ? e.detail.mfaToken : undefined;
      if (typeof token === "string") setMfaToken(token);
      else if (!captcha.after(e)) throw e;
    }
  });
  return (
    <FormModal
      size="sm"
      title={t("browseAs")}
      description={t("browseAsHint")}
      action={t(mfaToken ? "verify" : "browseAsStart")}
      busy={start.busy}
      error={start.error}
      disabled={mfaToken ? !code.trim() : !username.trim() || !password || captcha.waiting}
      onSubmit={() => void start.start()}
    >
      {mfaToken
        ? (
          <Field key="code" label={t("userCode")}>
            <Input autoFocus mono inputMode="numeric" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
          </Field>
        )
        : (
          <>
            <Field label={t("username")}>
              <Input autoFocus autoComplete="off" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} />
            </Field>
            <Field label={t("password")}>
              <PasswordInput autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            {captcha.field}
          </>
        )}
    </FormModal>
  );
}
