/** What the people of the app write in the blog, whoever they are. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback } from "react";
import { Badge, Field, NativeSelect } from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { useLinks } from "../ui/links";
import { ListTable } from "../ui/ListTable";
import { Screen } from "../ui/Screen";
import { Search } from "../ui/Search";
import { type Post, postsAtom, postsViewAtom } from "./data";
import { Nothing, Someone } from "./show";
import { engageTexts } from "./texts";

const TONES = { draft: "neutral", published: "success", archived: "warning" } as const;
export function PostStatus({ of }: { of: Post }) {
  const t = engageTexts.useText();
  return (
    <span className="dash-row">
      <Badge tone={TONES[of.status]}>{t(`d_${of.status}`)}</Badge>
      {of.isPremium ? <Badge tone="info">{t("paid")}</Badge> : null}
    </span>
  );
}

export default function BlogPage() {
  const t = engageTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const links = useLinks();
  const [view, setView] = useAtom(postsViewAtom);
  const list = useAtomValue(postsAtom);
  const reload = useSetAtom(postsAtom);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  return (
    <Screen wide title={c("blog")}>
      <div className="stack">
        <search className="filters">
          <Search value={view.q} label={t("searchPosts")} onChange={(q) => setView({ q })} />
          <Field label={t("status")}>
            <NativeSelect
              name="status"
              value={view.status}
              onChange={(e) => setView({ status: e.target.value })}
              options={[{ value: "", label: t("any") }, ...(["published", "draft", "archived"] as const).map((s) => ({ value: s, label: t(`d_${s}`) }))]}
            />
          </Field>
        </search>
        <ListTable
          list={list}
          reload={reload}
          page={view.page}
          onPage={goTo}
          caption={c("blog")}
          rowKey={(p) => p.objectId}
          empty={
            <Nothing
              filtered={!!(view.q || view.status)}
              clear={() => setView({ q: "", status: "" })}
              icon="document-text"
              title={t("noPosts")}
              hint={t("noPostsHint")}
            />
          }
          columns={[
            {
              key: "title",
              header: t("title"),
              pinned: "start",
              render: (p) => <span className="book__name"><a className="z-link" {...links.to(`blog/${encodeURIComponent(p.objectId)}`)}>{p.title}</a></span>,
            },
            { key: "status", header: t("status"), render: (p) => <PostStatus of={p} /> },
            { key: "author", header: t("author"), render: (p) => <Someone of={p.author} names={list.data?.names} /> },
            { key: "published", header: t("published"), render: (p) => <span className="figure">{f.day(p.publishedAt)}</span> },
            { key: "views", header: t("views"), align: "end", render: (p) => <span className="figure">{f.number(p.viewCount)}</span> },
          ]}
        />
      </div>
    </Screen>
  );
}
