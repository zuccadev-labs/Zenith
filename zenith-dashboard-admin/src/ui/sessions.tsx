/** Where an account is open: the same words for one's own and for somebody else's. */
import type { ReactNode } from "react";
import { RelativeTime, SettingRow } from "@zuccadev-labs/zuix/zui";
import { dateOf, useFormat, type When } from "../format";
import { texts } from "../i18n";

export interface OpenSession {
  sid: string;
  current: boolean;
  amr?: string[];
  createdAt: When;
  lastSeenAt: When;
  /** Only the browser and the system: Zenith keeps nothing else. */
  device?: { browser?: string; system?: string };
}

export function useDevice(): (s: OpenSession) => string {
  const t = texts.useText();
  return ({ device }) => {
    const { browser, system } = device ?? {};
    return browser && system ? t("deviceBoth", { browser, system }) : browser || system || t("deviceUnknown");
  };
}

export function SessionRow({ session, control }: { session: OpenSession; control: ReactNode }) {
  const t = texts.useText();
  const f = useFormat();
  const device = useDevice();
  const { amr = [] } = session;
  const seen = dateOf(session.lastSeenAt);
  const how = t(
    amr.some((m) => /webauthn|passkey|hwk|swk/.test(m)) && !amr.includes("pwd")
      ? "sessionPasskey"
      : amr.some((m) => /otp|mfa|recovery/.test(m))
      ? "sessionCode"
      : amr.includes("pwd")
      ? "sessionPassword"
      : "sessionOther",
  );
  return (
    <SettingRow
      label={device(session)}
      description={
        <>
          {how}. {t("sessionDates", { opened: f.day(session.createdAt) })} {seen ? <RelativeTime value={seen} locale={f.locale} /> : null}
        </>
      }
      control={control}
    />
  );
}
