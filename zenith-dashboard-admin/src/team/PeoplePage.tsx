/** Everybody with an account in the app: the team and whoever uses it. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useState } from "react";
import { Button, EmptyState } from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { useLinks } from "../ui/links";
import { ListTable } from "../ui/ListTable";
import { Screen } from "../ui/Screen";
import { Search } from "../ui/Search";
import { NewPerson } from "./Accounts";
import { mayAtom, nameOf, peopleAtom, peopleViewAtom } from "./data";
import { teamTexts } from "./texts";

export default function PeoplePage() {
  const t = teamTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const links = useLinks();
  const [view, setView] = useAtom(peopleViewAtom);
  const list = useAtomValue(peopleAtom);
  const reload = useSetAtom(peopleAtom);
  const may = useAtomValue(mayAtom);
  const [adding, setAdding] = useState(false);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  return (
    <Screen
      wide
      title={c("users")}
      actions={may.accounts ? <Button variant="primary" icon="plus" onClick={() => setAdding(true)}>{t("newPerson")}</Button> : undefined}
    >
      <div className="stack">
        <search className="filters">
          <Search value={view.q} label={t("searchPeople")} onChange={(q) => setView({ q })} />
        </search>
        <ListTable
          list={list}
          reload={reload}
          page={view.page}
          onPage={goTo}
          caption={c("users")}
          rowKey={(p) => p.objectId}
          empty={
            <EmptyState
              icon={view.q ? "magnifying-glass" : "users"}
              headingLevel={2}
              title={t(view.q ? "noMatches" : "noPeople")}
              description={t(view.q ? "noMatchesHint" : "noPeopleHint")}
              action={view.q ? <Button onClick={() => setView({ q: "" })}>{t("clearFilters")}</Button> : undefined}
            />
          }
          columns={[
            {
              key: "person",
              header: t("person"),
              pinned: "start",
              render: (p) => (
                <span className="book__name">
                  <a className="z-link" {...links.to(`people/${encodeURIComponent(p.objectId)}`)}>{nameOf(p)}</a>
                </span>
              ),
            },
            { key: "email", header: t("email"), render: (p) => p.email || <span className="quiet">{t("noEmail")}</span> },
            { key: "since", header: t("accountSince"), render: (p) => <span className="figure">{f.day(p.createdAt)}</span> },
          ]}
        />
      </div>
      {adding ? <NewPerson onClose={() => setAdding(false)} /> : null}
    </Screen>
  );
}
