/** One post of the blog, as its author wrote it, and what can be done with it. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Button, ConfirmDialog, DescriptionList, useToast } from "@zuccadev-labs/zuix/zui";
import { dateOf, useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { useLinks } from "../ui/links";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useQuickTask } from "../ui/use-task";
import { PostStatus } from "./BlogPage";
import { communityPath, mayAtom, type Post, postAtom, postGoneAtom, postsAtom } from "./data";
import { Gone, Someone, Written } from "./show";
import { engageTexts } from "./texts";

function One({ post }: { post: Post }) {
  const t = engageTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const links = useLinks();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayAtom);
  const reload = useSetAtom(postAtom);
  const reloadList = useSetAtom(postsAtom);
  const [asking, setAsking] = useState(false);
  const [what, setWhat] = useState<"withdraw" | "delete">("withdraw");
  const ask = (w: typeof what) => {
    setWhat(w);
    setAsking(true);
  };
  const path = communityPath("posts", post.objectId);
  const change = useQuickTask(async (body: Partial<Pick<Post, "status" | "isPremium">>, said: "isPublished" | "isWithdrawn" | "nowPaid" | "nowFree") => {
    await zenith.call(path, { method: "PUT", body });
    toast({ title: t(said), intent: "success" });
    reload();
    reloadList();
  });
  const remove = useQuickTask(async () => {
    await zenith.call(path, { method: "DELETE" });
    toast({ title: t("postDeleted"), intent: "success" });
    reloadList();
    links.go("blog", true);
  });
  const { title } = post;
  return (
    <Screen
      wide
      title={title}
      above={<a className="z-link" {...links.to("blog")}>{c("blog")}</a>}
      beside={<PostStatus of={post} />}
      actions={may.moderate
        ? (
          <div className="dash-row">
            {post.status === "published"
              ? <Button onClick={() => ask("withdraw")}>{t("withdraw")}</Button>
              : <Button variant="primary" loading={change.busy} onClick={() => void change.start({ status: "published" }, "isPublished")}>{t("publish")}</Button>}
            <Button
              loading={change.busy}
              onClick={() => void change.start({ isPremium: !post.isPremium }, post.isPremium ? "nowFree" : "nowPaid")}
            >
              {t(post.isPremium ? "makeFree" : "makePaid")}
            </Button>
            <Button icon="trash" onClick={() => ask("delete")}>{t("remove")}</Button>
          </div>
        )
        : null}
    >
      <div className="record record--list">
        <div className="record__main">
          <section className="panel">
            <h2>{t("text")}</h2>
            <Written text={post.text} />
          </section>
        </div>
        <div className="record__side">
          <section className="panel">
            <h2>{t("details")}</h2>
            <DescriptionList
              divided
              items={[
                { term: t("author"), description: <Someone of={post.author} names={post.names} /> },
                { term: t("created"), description: f.day(post.createdAt) },
                ...(dateOf(post.publishedAt) ? [{ term: t("published"), description: f.day(post.publishedAt) }] : []),
                { term: t("views"), description: f.number(post.viewCount) },
                { term: t("votes"), description: f.number(post.voteCount) },
              ]}
            />
          </section>
        </div>
      </div>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        intent={what === "delete" ? "danger" : "default"}
        title={t(what === "delete" ? "deletePost" : "withdrawTitle", { title })}
        description={t(what === "delete" ? "deletePostHint" : "withdrawHint")}
        confirmLabel={t(what === "delete" ? "remove" : "withdraw")}
        cancelLabel={c("cancel")}
        onConfirm={() => void (what === "delete" ? remove.start() : change.start({ status: "archived" }, "isWithdrawn"))}
      />
    </Screen>
  );
}

export default function PostPage() {
  const c = texts.useText();
  const post = useAtomValue(postAtom);
  const reload = useSetAtom(postAtom);
  if (useAtomValue(postGoneAtom)) return <Gone title={c("blog")} icon="document-text" to="blog" />;
  if (!post.data) return <Screen title={c("blog")}><Loaded of={post} reload={reload} rows={6}>{() => null}</Loaded></Screen>;
  return <One key={post.data.objectId} post={post.data} />;
}
