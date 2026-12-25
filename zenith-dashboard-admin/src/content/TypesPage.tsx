/** The types of content there are. */
import { useAtomValue, useSetAtom } from "jotai";
import { Badge, Button, EmptyState, Item, ItemGroup } from "@zuccadev-labs/zuix/zui";
import { texts } from "../i18n";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useLinks } from "../ui/links";
import { nameOfType, typesAtom } from "./model";
import { contentTexts } from "./texts";

export default function TypesPage() {
  const t = contentTexts.useText();
  const c = texts.useText();
  const links = useLinks();
  const types = useAtomValue(typesAtom);
  const reload = useSetAtom(typesAtom);
  const create = <Button variant="primary" icon="plus" onClick={() => links.go("content-types/new")}>{t("newType")}</Button>;
  return (
    <Screen title={c("content-types")} actions={types.data?.length ? create : null}>
      <Loaded of={types} reload={reload} rows={5}>
        {(all) =>
          all.length === 0
            ? <EmptyState icon="rectangle-stack" headingLevel={2} title={t("noTypes")} description={t("noTypesHint")} action={create} />
            : (
              <div className="stack">
                <p className="prose">{t("typesHint")}</p>
                <ItemGroup divided aria-label={c("content-types")}>
                  {all.map((type) => (
                    <Item
                      key={type.name}
                      title={<a className="z-link" {...links.to(`content-types/${encodeURIComponent(type.name)}`)}>{nameOfType(type)}</a>}
                      description={[t("fieldsN", { n: type.fields.length }), type.description].filter(Boolean).join(". ")}
                      meta={<Badge tone={type.public ? "info" : "neutral"}>{t(type.public ? "forReaders" : "forTeam")}</Badge>}
                    />
                  ))}
                </ItemGroup>
              </div>
            )}
      </Loaded>
    </Screen>
  );
}
