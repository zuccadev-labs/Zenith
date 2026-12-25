import { useAtomValue } from "jotai";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Alert, Button } from "@zuccadev-labs/zuix/zui";
import { ApiError } from "../api/client";
import { coreTexts } from "../i18n/core";
import { localeAtom, themeAtom } from "../state/preferences";

interface Told {
  captcha?: { answer?: unknown; failed?: unknown; width?: unknown; height?: unknown };
}

/** Room for a widget before it says its size, and the most a challenge gets. */
const SMALL = { width: 304, height: 78 };
const LARGE = { width: 500, height: 640 };
const within = (n: unknown, min: number, max: number) => Math.min(max, Math.max(min, Number(n) || 0));

/**
 * The CAPTCHA of a sign-in with a Zenith account. `src` is the page of its frame (server/captcha.ts). It shows once
 * Zenith asks for it, and each answer serves for one attempt.
 */
export function useCaptcha(src: string): {
  /** Goes in the form, before its button. */
  field: ReactNode;
  /** Goes with the password. */
  answer: string | undefined;
  /** It is on screen and still without an answer: sending the form would be refused. */
  waiting: boolean;
  /** To call when an attempt fails. True when Zenith only asked for the CAPTCHA: that is no error to show. */
  after: (error: unknown) => boolean;
} {
  const t = coreTexts.useText();
  const theme = useAtomValue(themeAtom);
  const lang = useAtomValue(localeAtom);
  const frame = useRef<HTMLIFrameElement>(null);
  const [asked, setAsked] = useState(false);
  const [round, setRound] = useState(0);
  const [answer, setAnswer] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [size, setSize] = useState(SMALL);
  const again = () => {
    setAnswer(undefined);
    setFailed(false);
    setSize(SMALL);
    setRound((n) => n + 1);
  };
  useEffect(() => {
    if (!asked) return;
    const hear = (e: MessageEvent<Told>) => {
      if (e.origin !== location.origin || !frame.current || e.source !== frame.current.contentWindow) return;
      const told = e.data?.captcha;
      if (!told) return;
      if (told.failed) setFailed(true);
      if ("answer" in told) {
        setAnswer(typeof told.answer === "string" && told.answer ? told.answer : undefined);
        if (told.answer) setFailed(false);
      }
      if ("height" in told) {
        setSize({
          width: within(told.width, SMALL.width, LARGE.width),
          height: within(told.height, SMALL.height, LARGE.height),
        });
      }
    };
    addEventListener("message", hear);
    return () => removeEventListener("message", hear);
  }, [asked]);
  const field = asked
    ? (
      <div className="dash-captcha">
        {failed
          ? (
            <Alert tone="danger" role="alert" actions={<Button size="sm" onClick={again}>{t("retry")}</Button>}>
              {t("captchaFailed")}
            </Alert>
          )
          : <p className="dash-captcha__hint" role="status">{t(answer ? "captchaDone" : "captchaAsked")}</p>}
        {failed ? null : (
          <iframe
            key={`${round} ${theme} ${lang}`}
            ref={frame}
            title={t("captcha")}
            src={`${src}?${new URLSearchParams({ theme, lang })}`}
            style={{ inlineSize: size.width, blockSize: size.height }}
          />
        )}
      </div>
    )
    : null;
  return {
    field,
    answer,
    waiting: asked && !answer,
    after(error) {
      const why = error instanceof ApiError && error.reason === "captcha" ? error.detail.captcha : undefined;
      if (why === "not_configured") return false;
      // Whatever Zenith said, it has already spent the answer.
      if (why !== undefined || asked) again();
      if (why !== undefined) setAsked(true);
      return why === "missing";
    },
  };
}
