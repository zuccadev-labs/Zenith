import { useAtomValue, useSetAtom } from "jotai";
import { useDeferredValue, useMemo, useState } from "react";
import { Button, IconButton, SearchInput, Skeleton } from "@zuccadev-labs/zuix/zui";
import { Sidebar, SidebarItem, SidebarSection } from "@zuccadev-labs/zuix/zout";
import { coreTexts, describeError } from "@core/i18n/core";
import { localeAtom } from "@core/state/preferences";
import {
  canEditSchemaAtom,
  classGroupsAtom,
  classNameAtom,
  countsAtom,
  dialogAtom,
  schemasAtom,
} from "../state";
import { texts } from "../i18n";
import { classPath, useLinks, useSlug } from "./navigation";

export function ClassList() {
  const t = texts.useText();
  const c = coreTexts.useText();
  const [query, setQuery] = useState("");
  const needle = useDeferredValue(query.trim().toLowerCase());
  const groups = useAtomValue(classGroupsAtom);
  const schemas = useAtomValue(schemasAtom);
  const reload = useSetAtom(schemasAtom);
  const canEdit = useAtomValue(canEditSchemaAtom);
  const open = useSetAtom(dialogAtom);
  const found = useMemo(() => {
    const match = (list: string[]) => needle ? list.filter((n) => n.toLowerCase().includes(needle)) : list;
    return { own: match(groups.own), system: match(groups.system), pieces: match(groups.pieces) };
  }, [groups, needle]);
  const none = schemas.data && !found.own.length && !found.system.length && !found.pieces.length;
  return (
    <>
      <div className="side__search">
        <SearchInput
          size="sm"
          aria-label={t("searchClasses")}
          placeholder={t("searchClasses")}
          value={query}
          onValueChange={setQuery}
        />
        {canEdit
          ? <IconButton size="sm" icon="plus" label={t("newClass")} onClick={() => open({ kind: "newClass" })} />
          : null}
      </div>
      <Sidebar aria-label={t("classes")} className="side__nav">
        {schemas.data ? null : schemas.status === "error"
          ? (
            <div className="side__note" role="alert">
              <p>{describeError(schemas.error, c)}</p>
              <Button size="sm" onClick={() => reload()}>{c("retry")}</Button>
            </div>
          )
          : <div className="side__note"><Skeleton lines={8} /></div>}
        {none ? <p className="side__note">{t("noClassMatches", { query: query.trim() })}</p> : null}
        {found.own.length
          ? <SidebarSection title={t("yourClasses")}><Rows names={found.own} /></SidebarSection>
          : schemas.data && !needle
          ? <p className="side__note">{t("noClasses")}</p>
          : null}
        {found.system.length
          ? <SidebarSection title={t("systemClasses")}><Rows names={found.system} /></SidebarSection>
          : null}
        {found.pieces.length
          ? (
            <SidebarSection
              // Opens on its own to show what the search found.
              key={needle ? "found" : "all"}
              title={t("pieceClasses")}
              count={found.pieces.length}
              countWhen="folded"
              defaultOpen={!!needle}
              unmountWhenClosed
            >
              <Rows names={found.pieces} />
            </SidebarSection>
          )
          : null}
      </Sidebar>
    </>
  );
}

function Rows({ names }: { names: string[] }) {
  const slug = useSlug();
  const links = useLinks();
  const current = useAtomValue(classNameAtom);
  const counts = useAtomValue(countsAtom).data;
  const locale = useAtomValue(localeAtom);
  const number = useMemo(() => new Intl.NumberFormat(locale, { notation: "compact" }), [locale]);
  return names.map((name) => {
    const to = classPath(slug, name);
    const count = counts?.get(name);
    return (
      <SidebarItem
        key={name}
        label={name}
        href={links.href(to)}
        onClick={links.follow(to)}
        active={name === current}
        badge={count === undefined ? undefined : number.format(count)}
      />
    );
  });
}
