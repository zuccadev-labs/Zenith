/** Where the conversations of the forum go. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Badge, Button, Checkbox, DataTable, EmptyState, Field, IconButton, Input, Textarea, useToast } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { Figure } from "../ui/Figure";
import { useLinks } from "../ui/links";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { categoriesAtom, type Category, COMMUNITY, communityPath, mayAtom } from "./data";
import { engageTexts } from "./texts";

function CategoryForm({ category, last, onClose, onDone }: { category?: Category; last: number; onClose: () => void; onDone: () => void }) {
  const t = engageTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const [name, setName] = useState(category?.name ?? "");
  const [about, setAbout] = useState(category?.description ?? "");
  const [position, setPosition] = useState<number | null>(category?.position ?? last + 1);
  const [isPrivate, setPrivate] = useState(category?.isPrivate ?? false);
  const [tried, setTried] = useState(false);
  return (
    <Ask
      title={category ? t("editCategory", { name: category.name }) : t("newCategory")}
      hint=""
      action={t(category ? "save" : "createCategory")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!name.trim()) return;
        await zenith.call(category ? communityPath("categories", category.objectId) : `${COMMUNITY}/categories`, {
          method: category ? "PUT" : "POST",
          body: { name: name.trim(), description: about.trim(), position: position ?? 0, isPrivate },
        });
        toast({ title: t("categorySaved"), intent: "success" });
        onDone();
      }}
    >
      <Field label={t("name")} required error={tried && !name.trim() ? t("required") : undefined}>
        <Input name="name" maxLength={200} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label={t("about")}>
        <Textarea name="about" rows={2} maxLength={2000} value={about} onChange={(e) => setAbout(e.target.value)} />
      </Field>
      <Field label={t("position")} hint={t("positionHint")}>
        <Figure kind="whole" value={position} onChange={setPosition} />
      </Field>
      <Checkbox checked={isPrivate} description={t("hiddenHint")} onCheckedChange={(on) => setPrivate(on === true)}>{t("hidden")}</Checkbox>
    </Ask>
  );
}

export default function CategoriesPage() {
  const t = engageTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const links = useLinks();
  const may = useAtomValue(mayAtom);
  const list = useAtomValue(categoriesAtom);
  const reload = useSetAtom(categoriesAtom);
  const [doing, setDoing] = useState<"new" | Category | null>(null);
  const create = may.moderate ? <Button variant="primary" icon="plus" onClick={() => setDoing("new")}>{t("newCategory")}</Button> : undefined;
  return (
    <Screen wide title={t("categories")} above={<a className="z-link" {...links.to("forum")}>{c("forum")}</a>} actions={create}>
      <Loaded of={list} reload={reload} rows={4}>
        {({ results }) =>
          results.length
            ? (
              <div className="book">
                <DataTable
                  framed
                  caption={t("categories")}
                  captionHidden
                  locale={f.locale}
                  rows={results}
                  rowKey={(x) => x.objectId}
                  columns={[
                    {
                      key: "name",
                      header: t("name"),
                      pinned: "start",
                      render: (x) => (
                        <span className="book__name">
                          <span className="dash-row">{x.name}{x.isPrivate ? <Badge tone="warning">{t("hidden")}</Badge> : null}</span>
                          {x.description ? <span className="quiet under">{x.description}</span> : null}
                        </span>
                      ),
                    },
                    { key: "n", header: t("conversations"), align: "end", render: (x) => <span className="figure">{f.number(x.postCount)}</span> },
                    ...(may.moderate
                      ? [{
                        key: "do",
                        header: <span className="z-sr-only">{t("actions")}</span>,
                        align: "end" as const,
                        render: (x: Category) => <IconButton icon="pencil" variant="ghost" label={t("editCategory", { name: x.name })} onClick={() => setDoing(x)} />,
                      }]
                      : []),
                  ]}
                />
              </div>
            )
            : <EmptyState icon="folder" headingLevel={2} title={t("noCategories")} description={t("noCategoriesHint")} />}
      </Loaded>
      {doing
        ? (
          <CategoryForm
            category={doing === "new" ? undefined : doing}
            last={Math.max(0, ...(list.data?.results ?? []).map((x) => x.position))}
            onClose={() => setDoing(null)}
            onDone={() => (setDoing(null), reload())}
          />
        )
        : null}
    </Screen>
  );
}
