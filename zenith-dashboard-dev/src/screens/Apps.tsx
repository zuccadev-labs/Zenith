import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { Badge, EmptyState, StatusDot } from "@zuccadev-labs/zuix/zui";
import type { AppInfo } from "@core/api/client";
import { Zenith } from "@core/api/zenith";
import { coreTexts, describeError } from "@core/i18n/core";
import { atomWithRefresh, unwrap } from "jotai/utils";
import { sessionAtom } from "@core/state/session";
import { AccountMenu } from "@core/ui/AccountMenu";
import { Brand } from "@core/ui/Brand";
import { texts } from "../i18n";
import type { ServerInfo } from "../state";
import { AppLink } from "../ui/AppLink";
import { AppColours } from "../ui/AppColours";

type Health = { ok: true; version: string } | { ok: false; error: unknown };

/** Whether each app's Zenith answers, and with what version. */
const healthAtom = unwrap(atomWithRefresh(async (get): Promise<ReadonlyMap<string, Health>> => {
  const apps = get(sessionAtom)?.apps ?? [];
  return new Map(
    await Promise.all(apps.map(async (app): Promise<[string, Health]> => {
      try {
        const info = await new Zenith(app.slug).call<ServerInfo>("/serverInfo");
        return [app.slug, { ok: true, version: info.parseServerVersion ?? "" }];
      } catch (error) {
        return [app.slug, { ok: false, error }];
      }
    })),
  );
}));

export default function Apps() {
  const t = texts.useText();
  const apps = useAtomValue(sessionAtom)?.apps ?? [];
  useEffect(() => {
    document.title = `${t("apps")} – Zenith Dashboard`;
  }, [t]);
  return (
    <div className="apps">
      <header className="apps__bar">
        <Brand name="Zenith Dashboard" />
        <span className="apps__account"><AccountMenu /></span>
      </header>
      <main className="apps__main">
        <h1>{t("apps")}</h1>
        {apps.length
          ? <ul className="apps__list">{apps.map((app) => <App key={app.slug} app={app} />)}</ul>
          : <EmptyState icon="cube" headingLevel={2} title={t("noApps")} description={t("noAppsHint")} />}
      </main>
    </div>
  );
}

function App({ app }: { app: AppInfo }) {
  const t = texts.useText();
  const c = coreTexts.useText();
  const health = useAtomValue(healthAtom)?.get(app.slug);
  return (
    <li className="apps__item">
      {app.iconName
        ? <img src={new URL(`appicons/${encodeURIComponent(app.iconName)}`, document.baseURI).pathname} alt="" width={40} height={40} />
        : <span className="apps__initial" aria-hidden="true">{app.appName.slice(0, 1).toUpperCase()}</span>}
      <div className="apps__text">
        <AppLink className="apps__name" to={`/apps/${encodeURIComponent(app.slug)}/browser`} translate="no">
          {app.appName}
        </AppLink>
        <span className="apps__url dash-clip" translate="no">{app.serverURL}</span>
      </div>
      <span className="apps__marks">
        <AppColours app={app} />
        {app.production ? <Badge tone="warning">{t("production")}</Badge> : null}
        {app.readOnly ? <Badge icon="lock-closed">{t("readOnly")}</Badge> : null}
      </span>
      <span className="apps__health">
        {!health
          ? t("checking")
          : health.ok
          ? <StatusDot tone="success" label={t("answers", { version: health.version })} />
          : <StatusDot tone="danger" label={describeError(health.error, c)} />}
      </span>
    </li>
  );
}
