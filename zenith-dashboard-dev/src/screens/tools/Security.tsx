import { useAtomValue, useStore } from "jotai";
import { Badge, EmptyState } from "@zuccadev-labs/zuix/zui";
import { findingsAtom, schemasAtom, securityReportAtom, serverFeaturesAtom, serverInfoAtom } from "../../state";
import { texts, type TextKey } from "../../i18n";
import { tools } from "../../i18n/tools";
import { AppLink } from "../../ui/AppLink";
import { classPath, useSlug } from "../../ui/navigation";
import { Loaded, Page, Refresh } from "../../ui/Page";

const TONES = { high: "danger", medium: "warning", low: "neutral" } as const;

export default function Security() {
  const t = tools.useText();
  const b = texts.useText();
  const slug = useSlug();
  const store = useStore();
  const schemas = useAtomValue(schemasAtom);
  const findings = useAtomValue(findingsAtom);
  const check = useAtomValue(serverFeaturesAtom).settings?.securityCheck;
  const reload = () => {
    store.set(schemasAtom);
    store.set(serverInfoAtom);
    store.set(securityReportAtom);
  };
  return (
    <Page title={t("section_security")} actions={<Refresh onClick={reload} />}>
      <p className="muted page__intro">{t("securityHint")}</p>
      {check === true ? <Report /> : check === false ? <p className="muted page__intro">{t("reportOff")}</p> : null}
      {check === true ? <h2 className="findings__title">{t("ownReview")}</h2> : null}
      <Loaded of={{ ...schemas, data: findings }} reload={reload}>
        {(list) =>
          list.length
            ? (
              <ul className="findings">
                {list.map((f) => (
                  <li key={`${f.id}:${f.className ?? ""}`}>
                    <Badge tone={TONES[f.level]}>{t(`level_${f.level}`)}</Badge>
                    <div>
                      <h3>{t(`finding_${f.id}`, { name: f.className ?? "" })}</h3>
                      <p>
                        {t(`finding_${f.id}Fix`, {
                          operations: (f.operations ?? []).map((o) => b(`op_${o}` as TextKey).toLowerCase()).join(", "),
                        })}
                      </p>
                      {f.className ? <AppLink to={classPath(slug, f.className)}>{t("openPermissions")}</AppLink> : null}
                    </div>
                  </li>
                ))}
              </ul>
            )
            : <EmptyState icon="shield-check" headingLevel={2} title={t("allGood")} description={t("allGoodHint")} />}
      </Loaded>
    </Page>
  );
}

/** What Zenith says of itself. Its texts come in English, as its errors. */
function Report() {
  const t = tools.useText();
  const store = useStore();
  const report = useAtomValue(securityReportAtom);
  return (
    <section>
      <h2 className="findings__title">{t("report")}</h2>
      <Loaded of={report} reload={() => store.set(securityReportAtom)}>
        {(groups) => {
          const checks = groups.flatMap((g) => g.checks.map((c) => ({ ...c, group: g.name })));
          const failed = checks.filter((c) => c.state === "fail");
          if (!failed.length) return <p className="muted">{t("reportGood", { count: checks.length })}</p>;
          return (
            <>
              <ul className="findings">
                {failed.map((c) => (
                  <li key={`${c.group}:${c.title}`}>
                    <Badge tone="warning">{t("check_fail")}</Badge>
                    <div>
                      <h3 lang="en">{c.title}</h3>
                      <p lang="en">{c.warning} {c.solution}</p>
                    </div>
                  </li>
                ))}
              </ul>
              <p className="muted">{t("reportPassed", { count: checks.length - failed.length })}</p>
            </>
          );
        }}
      </Loaded>
    </section>
  );
}
