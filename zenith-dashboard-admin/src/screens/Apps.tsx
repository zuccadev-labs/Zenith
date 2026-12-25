import { useAtomValue } from "jotai";
import { Link, useLocation } from "react-router";
import { Alert, Avatar, Badge } from "@zuccadev-labs/zuix/zui";
import { AuthLayout } from "@zuccadev-labs/zuix/zout";
import { Brand } from "@core/ui/Brand";
import { PreferenceButtons } from "@core/ui/PreferenceButtons";
import { texts } from "../i18n";
import { appsAtom } from "../state";
import { useTitle } from "../ui/Screen";

/** The apps of the configuration. Each has its own sign-in. */
export function AppsPage() {
  const t = texts.useText();
  const apps = useAtomValue(appsAtom).data ?? [];
  const missing = (useLocation().state as { missing?: string } | null)?.missing;
  useTitle(t("seeApps"));
  return (
    <AuthLayout brand={<Brand name="Zenith Admin" />} title={t("chooseApp")} footer={<PreferenceButtons />}>
      {missing ? <Alert tone="warning">{t("appNotFound")}</Alert> : null}
      <ul className="apps">
        {apps.map((app) => (
          <li key={app.slug} className="apps__item">
            {app.iconName
              ? <img src={new URL(`appicons/${encodeURIComponent(app.iconName)}`, document.baseURI).pathname} alt="" width={36} height={36} />
              : <Avatar name={app.appName} size="md" aria-hidden="true" />}
            <Link to={`/apps/${encodeURIComponent(app.slug)}/`} className="apps__name" translate="no">{app.appName}</Link>
            {app.production ? <Badge tone="warning">{t("production")}</Badge> : null}
          </li>
        ))}
      </ul>
    </AuthLayout>
  );
}
