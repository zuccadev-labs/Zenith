import { useAtomValue, useStore } from "jotai";
import { Badge, EmptyState } from "@zuccadev-labs/zuix/zui";
import { findingsAtom, schemasAtom, serverInfoAtom } from "../../state";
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
  const reload = () => {
    store.set(schemasAtom);
    store.set(serverInfoAtom);
  };
  return (
    <Page title={t("section_security")} actions={<Refresh onClick={reload} />}>
      <p className="muted page__intro">{t("securityHint")}</p>
      <Loaded of={{ ...schemas, data: findings }} reload={reload}>
        {(list) =>
          list.length
            ? (
              <ul className="findings">
                {list.map((f) => (
                  <li key={`${f.id}:${f.className ?? ""}`}>
                    <Badge tone={TONES[f.level]}>{t(`level_${f.level}`)}</Badge>
                    <div>
                      <h2>{t(`finding_${f.id}`, { name: f.className ?? "" })}</h2>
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
