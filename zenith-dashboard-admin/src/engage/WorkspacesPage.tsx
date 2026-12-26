/** The groups the people of the app work in. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback } from "react";
import { Badge } from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { useLinks } from "../ui/links";
import { ListTable } from "../ui/ListTable";
import { Screen } from "../ui/Screen";
import { Search } from "../ui/Search";
import { workspacesAtom, workspacesViewAtom } from "./data";
import { Nothing } from "./show";
import { engageTexts } from "./texts";

export default function WorkspacesPage() {
  const t = engageTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const links = useLinks();
  const [view, setView] = useAtom(workspacesViewAtom);
  const list = useAtomValue(workspacesAtom);
  const reload = useSetAtom(workspacesAtom);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  return (
    <Screen wide title={c("workspaces")}>
      <div className="stack">
        <search className="filters">
          <Search value={view.q} label={t("searchWorkspaces")} onChange={(q) => setView({ q })} />
        </search>
        <ListTable
          list={list}
          reload={reload}
          page={view.page}
          onPage={goTo}
          caption={c("workspaces")}
          rowKey={(w) => w.workspaceId}
          empty={<Nothing filtered={!!view.q} clear={() => setView({ q: "" })} icon="user-group" title={t("noWorkspaces")} hint={t("noWorkspacesHint")} />}
          columns={[
            {
              key: "name",
              header: t("workspace"),
              pinned: "start",
              render: (w) => <span className="book__name"><a className="z-link" {...links.to(`workspaces/${encodeURIComponent(w.workspaceId)}`)}>{w.workspaceId}</a></span>,
            },
            { key: "members", header: t("members"), align: "end", render: (w) => <span className="figure">{f.number(w.members)}</span> },
            {
              key: "admins",
              header: t("admins"),
              align: "end",
              render: (w) => w.admins ? <span className="figure">{f.number(w.admins)}</span> : <Badge tone="warning">{t("noAdmins")}</Badge>,
            },
          ]}
        />
      </div>
    </Screen>
  );
}
