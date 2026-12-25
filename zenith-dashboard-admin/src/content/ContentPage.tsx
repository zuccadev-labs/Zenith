/** Everything written, whatever its type, with the last thing changed first. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useEffect, useState } from "react";
import { Badge, Button, DataTable, EmptyState, Field, Menu, NativeSelect, SearchInput } from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useLinks } from "../ui/links";
import { allowsAtom, entriesAtom, entriesViewAtom, nameOfType, PAGE, titleOf, typesAtom } from "./model";
import { StatusBadge, useMoment, whoOf } from "./show";
import { contentTexts } from "./texts";

/** What is typed is asked for once the person stops, and follows what is changed elsewhere. */
export function Search({ value, label, onChange }: { value: string; label: string; onChange: (q: string) => void }) {
  const t = contentTexts.useText();
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setText(value);
  }
  useEffect(() => {
    if (text === value) return;
    const wait = setTimeout(() => onChange(text), 300);
    return () => clearTimeout(wait);
  }, [text, value, onChange]);
  return <SearchInput value={text} onValueChange={setText} maxLength={200} aria-label={label} placeholder={t("search")} />;
}

export default function ContentPage() {
  const t = contentTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const links = useLinks();
  const moment = useMoment();
  const allows = useAtomValue(allowsAtom);
  const types = useAtomValue(typesAtom);
  const reloadTypes = useSetAtom(typesAtom);
  const [view, setView] = useAtom(entriesViewAtom);
  const list = useAtomValue(entriesAtom);
  const reload = useSetAtom(entriesAtom);
  const pages = Math.max(1, Math.ceil((list.data?.count ?? 0) / PAGE));
  useEffect(() => {
    if (list.status === "ready" && view.page > pages) setView({ page: pages });
  }, [list.status, view.page, pages, setView]);
  const filtered = !!(view.q || view.type || view.status);
  const all = types.data ?? [];
  const create = !allows.edit || !all.length
    ? null
    : all.length === 1
    ? <Button variant="primary" icon="plus" onClick={() => links.go(`content/new/${encodeURIComponent(all[0]!.name)}`)}>{t("newEntry")}</Button>
    : (
      <Menu
        label={t("newEntry")}
        align="end"
        items={all.map((type) => ({
          id: type.name,
          label: nameOfType(type),
          onSelect: () => links.go(`content/new/${encodeURIComponent(type.name)}`),
        }))}
        trigger={<Button variant="primary" icon="plus">{t("newEntry")}</Button>}
      />
    );
  return (
    <Screen wide title={c("content")} actions={create}>
      <Loaded of={types} reload={reloadTypes} rows={8}>
        {(known) =>
          known.length === 0
            ? (
              <EmptyState
                icon="rectangle-stack"
                headingLevel={2}
                title={t("noTypes")}
                description={t(allows.types ? "noTypesHint" : "noTypesAsk")}
                action={allows.types ? <Button variant="primary" onClick={() => links.go("content-types/new")}>{t("createType")}</Button> : undefined}
              />
            )
            : (
              <div className="stack">
                <search className="filters">
                  <Search value={view.q} label={t("searchEntries")} onChange={(q) => setView({ q })} />
                  <Field label={t("type")} layout="inline">
                    <NativeSelect
                      block={false}
                      value={view.type}
                      onChange={(e) => setView({ type: e.target.value })}
                      options={[{ value: "", label: t("allTypes") }, ...known.map((x) => ({ value: x.name, label: nameOfType(x) }))]}
                    />
                  </Field>
                  <Field label={t("status")} layout="inline">
                    <NativeSelect
                      block={false}
                      value={view.status}
                      onChange={(e) => setView({ status: e.target.value })}
                      options={[
                        { value: "", label: t("any") },
                        { value: "draft", label: t("isDraft") },
                        { value: "published", label: t("isPublished") },
                        { value: "scheduled", label: t("isScheduled") },
                      ]}
                    />
                  </Field>
                </search>
                <Loaded of={list} reload={reload} rows={8}>
                  {(page) =>
                    page.count === 0
                      ? (
                        <EmptyState
                          icon={filtered ? "magnifying-glass" : "newspaper"}
                          headingLevel={2}
                          title={t(filtered ? "noMatches" : "noEntries")}
                          description={t(filtered ? "noMatchesHint" : "noEntriesHint")}
                          action={filtered
                            ? <Button onClick={() => setView({ q: "", type: "", status: "" })}>{t("clearFilters")}</Button>
                            : create ?? undefined}
                        />
                      )
                      : (
                        <div className="book" aria-busy={list.status === "loading"}>
                          <DataTable
                            framed
                            caption={c("content")}
                            captionHidden
                            locale={f.locale}
                            rows={page.results}
                            rowKey={(e) => e.objectId}
                            manualPagination
                            pageSize={PAGE}
                            page={view.page}
                            rowCount={page.count}
                            onPageChange={(n) => setView({ page: n })}
                            columns={[
                              {
                                key: "title",
                                header: t("title"),
                                pinned: "start",
                                render: (e) => (
                                  <span className="book__name">
                                    <a className="z-link" {...links.to(`content/${encodeURIComponent(e.objectId)}`)}>
                                      {titleOf(known.find((x) => x.name === e.type), e.fields) || t("untitled")}
                                    </a>
                                  </span>
                                ),
                              },
                              { key: "type", header: t("type"), render: (e) => nameOfType(known.find((x) => x.name === e.type), e.type) },
                              {
                                key: "status",
                                header: t("status"),
                                render: (e) => (
                                  <span className="dash-row">
                                    <StatusBadge status={e.status} />
                                    {e.scheduleError ? <Badge tone="danger">{t("scheduleFailed")}</Badge> : null}
                                    {e.publishAt ? <span className="quiet">{t("goesOut", { when: moment(e.publishAt) })}</span> : null}
                                    {e.unpublishAt ? <span className="quiet">{t("comesDown", { when: moment(e.unpublishAt) })}</span> : null}
                                  </span>
                                ),
                              },
                              {
                                key: "updatedAt",
                                header: t("changed"),
                                render: (e) => {
                                  const when = moment(e.updatedAt);
                                  const who = whoOf(e.updatedBy, page.names, t);
                                  return who ? t("changedBy", { when, who }) : when;
                                },
                              },
                            ]}
                          />
                        </div>
                      )}
                </Loaded>
              </div>
            )}
      </Loaded>
    </Screen>
  );
}
