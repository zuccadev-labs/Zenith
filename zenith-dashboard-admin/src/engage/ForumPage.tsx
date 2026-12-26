/** The conversations of the forum, the ones of private categories too. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback } from "react";
import { Badge, Button, Field, NativeSelect } from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { useLinks } from "../ui/links";
import { ListTable } from "../ui/ListTable";
import { Screen } from "../ui/Screen";
import { Search } from "../ui/Search";
import { categoriesAtom, nameIn, type Thread, threadsAtom, threadsViewAtom } from "./data";
import { Nothing, Someone } from "./show";
import { engageTexts } from "./texts";

const NO_FILTERS = { q: "", category: "", state: "" };

export function ThreadStatus({ of }: { of: Thread }) {
  const t = engageTexts.useText();
  return (
    <span className="dash-row">
      {of.closed
        ? <Badge tone="neutral">{t("h_closed")}</Badge>
        : of.solved
        ? <Badge tone="success">{t("h_solved")}</Badge>
        : <Badge tone="info">{t("h_open")}</Badge>}
      {of.isPinned ? <Badge tone="accent">{t("h_pinned")}</Badge> : null}
      {of.isPremium ? <Badge tone="info">{t("paid")}</Badge> : null}
    </span>
  );
}

export default function ForumPage() {
  const t = engageTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const links = useLinks();
  const [view, setView] = useAtom(threadsViewAtom);
  const list = useAtomValue(threadsAtom);
  const reload = useSetAtom(threadsAtom);
  const categories = useAtomValue(categoriesAtom).data?.results ?? [];
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  return (
    <Screen wide title={c("forum")} actions={<Button icon="folder" onClick={() => links.go("forum/categories")}>{t("categories")}</Button>}>
      <div className="stack">
        <search className="filters">
          <Search value={view.q} label={t("searchThreads")} onChange={(q) => setView({ q })} />
          <Field label={t("category")}>
            <NativeSelect
              name="category"
              value={view.category}
              onChange={(e) => setView({ category: e.target.value })}
              options={[{ value: "", label: t("anyCategory") }, ...categories.map((x) => ({ value: x.objectId, label: x.name }))]}
            />
          </Field>
          <Field label={t("status")}>
            <NativeSelect
              name="state"
              value={view.state}
              onChange={(e) => setView({ state: e.target.value })}
              options={[{ value: "", label: t("any") }, ...(["open", "solved", "closed", "pinned"] as const).map((s) => ({ value: s, label: t(`h_${s}`) }))]}
            />
          </Field>
        </search>
        <ListTable
          list={list}
          reload={reload}
          page={view.page}
          onPage={goTo}
          caption={c("forum")}
          rowKey={(x) => x.objectId}
          empty={
            <Nothing
              filtered={!!(view.q || view.category || view.state)}
              clear={() => setView(NO_FILTERS)}
              icon="chat-bubble-left-right"
              title={t("noThreads")}
              hint={t("noThreadsHint")}
            />
          }
          columns={[
            {
              key: "title",
              header: t("thread"),
              pinned: "start",
              render: (x) => (
                <span className="book__name">
                  <a className="z-link" {...links.to(`forum/${encodeURIComponent(x.objectId)}`)}>{x.title}</a>
                  <span className="quiet under">{nameIn(list.data?.names, x.category)}</span>
                </span>
              ),
            },
            { key: "status", header: t("status"), render: (x) => <ThreadStatus of={x} /> },
            { key: "author", header: t("author"), render: (x) => <Someone of={x.author} names={list.data?.names} /> },
            { key: "replies", header: t("replies"), align: "end", render: (x) => <span className="figure">{f.number(x.replyCount)}</span> },
            { key: "last", header: t("lastReply"), render: (x) => <span className="figure">{f.day(x.replyCount ? x.lastReplyAt : null)}</span> },
          ]}
        />
      </div>
    </Screen>
  );
}
