/** One conversation of the forum with its answers, and what can be done with them. */
import { useAtomValue, useSetAtom } from "jotai";
import { useEffect, useState } from "react";
import { Badge, Button, ConfirmDialog, DescriptionList, IconButton, Item, ItemGroup, Menu, Pagination, useToast } from "@zuccadev-labs/zuix/zui";
import { useMoment } from "../books/show";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { useLinks } from "../ui/links";
import { PAGE } from "../ui/list";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useQuickTask } from "../ui/use-task";
import { categoriesAtom, communityPath, mayAtom, nameIn, repliesAtom, repliesPageAtom, type Reply, type Thread, threadAtom, threadGoneAtom, threadsAtom } from "./data";
import { ThreadStatus } from "./ForumPage";
import { Gone, Someone, Written } from "./show";
import { engageTexts } from "./texts";

function Replies() {
  const t = engageTexts.useText();
  const c = texts.useText();
  const moment = useMoment();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayAtom);
  const list = useAtomValue(repliesAtom);
  const reload = useSetAtom(repliesAtom);
  const reloadThread = useSetAtom(threadAtom);
  const reloadThreads = useSetAtom(threadsAtom);
  const page = useAtomValue(repliesPageAtom);
  const setPage = useSetAtom(repliesPageAtom);
  const [leaving, setLeaving] = useState<Reply | null>(null);
  const [asking, setAsking] = useState(false);
  const names = list.data?.names;
  const nameOf = (r: Reply | null) => nameIn(names, r?.author ?? null) || t("missingAccount");
  const pages = Math.max(1, Math.ceil((list.data?.count ?? 0) / PAGE));
  useEffect(() => {
    if (list.status === "ready" && page > pages) setPage(pages);
  }, [list.status, page, pages, setPage]);
  const remove = useQuickTask(async (r: Reply) => {
    await zenith.call(communityPath("replies", r.objectId), { method: "DELETE" });
    toast({ title: t("replyDeleted"), intent: "success" });
    reload();
    reloadThread();
    reloadThreads();
  });
  return (
    <section className="panel">
      <h2>{t("replies")}</h2>
      <Loaded of={list} reload={reload} rows={3}>
        {({ results }) =>
          results.length
            ? (
              <ItemGroup divided aria-label={t("replies")}>
                {results.map((r) => (
                  <Item
                    key={r.objectId}
                    title={
                      <span className="dash-row">
                        <Someone of={r.author} names={names} />
                        {r.isAccepted ? <Badge tone="success">{t("accepted")}</Badge> : null}
                      </span>
                    }
                    description={<Written text={r.text} />}
                    meta={moment(r.createdAt)}
                    actions={may.moderate
                      ? (
                        <IconButton
                          icon="trash"
                          variant="ghost"
                          label={t("deleteReply", { name: nameOf(r) })}
                          onClick={() => {
                            setLeaving(r);
                            setAsking(true);
                          }}
                        />
                      )
                      : undefined}
                  />
                ))}
              </ItemGroup>
            )
            : <p className="quiet">{t("noReplies")}</p>}
      </Loaded>
      {pages > 1 ? <Pagination page={page} pageCount={pages} onPageChange={setPage} /> : null}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        intent="danger"
        title={t("deleteReplyTitle", { name: nameOf(leaving) })}
        description={t("deleteReplyHint")}
        confirmLabel={t("remove")}
        cancelLabel={c("cancel")}
        onConfirm={() => leaving && void remove.start(leaving)}
      />
    </section>
  );
}

function One({ thread }: { thread: Thread }) {
  const t = engageTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const links = useLinks();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayAtom);
  const reload = useSetAtom(threadAtom);
  const reloadList = useSetAtom(threadsAtom);
  const reloadCategories = useSetAtom(categoriesAtom);
  const [deleting, setDeleting] = useState(false);
  const path = communityPath("threads", thread.objectId);
  const change = useQuickTask(
    async (body: Partial<Pick<Thread, "closed" | "isPinned" | "isPremium">>, said: "nowClosed" | "nowOpen" | "nowPinned" | "nowUnpinned" | "nowPaid" | "nowFree") => {
      await zenith.call(path, { method: "PUT", body });
      toast({ title: t(said), intent: "success" });
      reload();
      reloadList();
    },
  );
  const remove = useQuickTask(async () => {
    await zenith.call(path, { method: "DELETE" });
    toast({ title: t("threadDeleted"), intent: "success" });
    reloadList();
    reloadCategories();
    links.go("forum", true);
  });
  const { title, closed, isPinned, isPremium } = thread;
  return (
    <Screen
      wide
      title={title}
      above={<a className="z-link" {...links.to("forum")}>{c("forum")}</a>}
      beside={<ThreadStatus of={thread} />}
      actions={may.moderate
        ? (
          <div className="dash-row">
            <Button loading={change.busy} onClick={() => void change.start({ closed: !closed }, closed ? "nowOpen" : "nowClosed")}>{t(closed ? "open" : "close")}</Button>
            <Menu
              label={t("actionsOf", { name: title })}
              align="end"
              trigger={<IconButton icon="ellipsis-horizontal" label={t("actionsOf", { name: title })} />}
              items={[
                {
                  id: "pin",
                  label: t(isPinned ? "unpin" : "pin"),
                  icon: "bookmark",
                  onSelect: () => void change.start({ isPinned: !isPinned }, isPinned ? "nowUnpinned" : "nowPinned"),
                },
                {
                  id: "paid",
                  label: t(isPremium ? "makeFree" : "makePaid"),
                  icon: "ticket",
                  onSelect: () => void change.start({ isPremium: !isPremium }, isPremium ? "nowFree" : "nowPaid"),
                },
                { id: "remove", label: t("remove"), icon: "trash", danger: true, onSelect: () => setDeleting(true) },
              ]}
            />
          </div>
        )
        : null}
    >
      <div className="record record--list">
        <div className="record__main">
          <section className="panel">
            <h2>{t("text")}</h2>
            <Written text={thread.text} />
          </section>
          <Replies />
        </div>
        <div className="record__side">
          <section className="panel">
            <h2>{t("details")}</h2>
            <DescriptionList
              divided
              items={[
                { term: t("author"), description: <Someone of={thread.author} names={thread.names} /> },
                { term: t("category"), description: nameIn(thread.names, thread.category) },
                { term: t("created"), description: f.day(thread.createdAt) },
                { term: t("replies"), description: f.number(thread.replyCount) },
                { term: t("views"), description: f.number(thread.viewCount) },
              ]}
            />
          </section>
        </div>
      </div>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        intent="danger"
        title={t("deleteThread", { title })}
        description={t("deleteThreadHint", { n: thread.replyCount })}
        confirmLabel={t("remove")}
        cancelLabel={c("cancel")}
        onConfirm={() => void remove.start()}
      />
    </Screen>
  );
}

export default function ThreadPage() {
  const c = texts.useText();
  const thread = useAtomValue(threadAtom);
  const reload = useSetAtom(threadAtom);
  if (useAtomValue(threadGoneAtom)) return <Gone title={c("forum")} icon="chat-bubble-left-right" to="forum" />;
  if (!thread.data) return <Screen title={c("forum")}><Loaded of={thread} reload={reload} rows={6}>{() => null}</Loaded></Screen>;
  return <One key={thread.data.objectId} thread={thread.data} />;
}
