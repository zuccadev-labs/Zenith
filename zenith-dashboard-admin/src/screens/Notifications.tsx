import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  IconButton,
  Item,
  ItemGroup,
  Pagination,
  RelativeTime,
  SegmentedControl,
  useToast,
} from "@zuccadev-labs/zuix/zui";
import { dateOf, useFormat } from "../format";
import { AboutLink } from "../books/show";
import { texts } from "../i18n";
import { unreadAtom, zenithAtom } from "../state";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useQuickTask } from "../ui/use-task";
import { listAtom, type Notice, onlyUnreadAtom, PAGE, pageAtom } from "./notifications-data";

export default function Notifications() {
  const t = texts.useText();
  const { locale } = useFormat();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const [only, setOnly] = useAtom(onlyUnreadAtom);
  const [page, setPage] = useAtom(pageAtom);
  const list = useAtomValue(listAtom);
  const reloadList = useSetAtom(listAtom);
  const unread = useAtomValue(unreadAtom).data ?? 0;
  const reloadUnread = useSetAtom(unreadAtom);
  const [leaving, setLeaving] = useState<Notice | null>(null);
  const reload = () => {
    reloadList();
    reloadUnread();
  };
  const route = (n: Notice) => `/zen/notifications/${encodeURIComponent(n.objectId)}`;
  const read = useQuickTask(async (n: Notice) => {
    await zenith.call(`${route(n)}/read`, { method: "PUT" });
    reload();
  });
  const readAll = useQuickTask(async () => {
    const { markedRead } = await zenith.call<{ markedRead: number }>("/zen/notifications/read-all", { method: "POST" });
    toast({ title: t("markedAll", { n: markedRead }), intent: "success" });
    setPage(1);
    reload();
  });
  const remove = useQuickTask(async (n: Notice) => {
    await zenith.call(route(n), { method: "DELETE" });
    toast({ title: t("removed"), intent: "success" });
    reload();
  });
  const pages = Math.max(1, Math.ceil((list.data?.total ?? 0) / PAGE));
  // The last one of a page was read or deleted: the page before is now the last.
  useEffect(() => {
    if (list.status === "ready" && page > pages) setPage(pages);
  }, [list.status, page, pages, setPage]);
  return (
    <Screen
      title={t("notifications")}
      actions={unread > 0
        ? <Button icon="envelope-open" loading={readAll.busy} onClick={() => void readAll.start()}>{t("markAllRead")}</Button>
        : null}
    >
      <SegmentedControl
        label={t("notifications")}
        value={only ? "unread" : "all"}
        onValueChange={(v) => {
          setOnly(v === "unread");
          setPage(1);
        }}
        items={[{ value: "all", label: t("all") }, { value: "unread", label: t("unread") }]}
      />
      <Loaded of={list} reload={reload} rows={6}>
        {({ results }) =>
          results.length
            ? (
              <ItemGroup divided framed aria-label={t("notifications")}>
                {results.map((n) => (
                  <Item
                    key={n.objectId}
                    title={
                      <span className="dash-row">
                        <AboutLink of={n}>{n.title || n.body}</AboutLink>
                        {n.isRead ? null : <Badge tone="accent">{t("newBadge")}</Badge>}
                      </span>
                    }
                    description={n.title ? n.body : undefined}
                    meta={dateOf(n.createdAt) ? <RelativeTime value={dateOf(n.createdAt)!} locale={locale} /> : null}
                    actions={
                      <>
                        {n.isRead
                          ? null
                          : (
                            <IconButton
                              icon="check"
                              variant="ghost"
                              label={`${t("markRead")}: ${n.title || n.body}`}
                              onClick={() => void read.start(n)}
                            />
                          )}
                        <IconButton
                          icon="trash"
                          variant="ghost"
                          label={t("deleteNamed", { name: n.title || n.body })}
                          onClick={() => setLeaving(n)}
                        />
                      </>
                    }
                  />
                ))}
              </ItemGroup>
            )
            : (
              <EmptyState
                icon="bell"
                headingLevel={2}
                title={t(only ? "nothingUnread" : "noNotifications")}
                description={t(only ? "nothingUnreadHint" : "noNotificationsHint")}
              />
            )}
      </Loaded>
      {pages > 1 ? <Pagination page={page} pageCount={pages} onPageChange={setPage} /> : null}
      <ConfirmDialog
        open={!!leaving}
        onOpenChange={(open) => open || setLeaving(null)}
        intent="danger"
        title={t("removeNotification")}
        description={t("removeNotificationHint", { title: leaving?.title || leaving?.body || "" })}
        confirmLabel={t("remove")}
        cancelLabel={t("cancel")}
        onConfirm={() => leaving && void remove.start(leaving)}
      />
    </Screen>
  );
}
