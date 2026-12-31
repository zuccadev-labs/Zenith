import { useAtomValue } from "jotai";
import { type ReactNode, useContext, useEffect } from "react";
import { Button, EmptyState, ErrorState, Skeleton, Tabs } from "@zuccadev-labs/zuix/zui";
import { isMissing } from "@core/api/zenith";
import { coreTexts, describeError } from "@core/i18n/core";
import type { Resource } from "@core/state/resource";
import { appAtom } from "../state";
import { tools } from "../i18n/tools";
import { ShellMenuContext } from "./shell-menu";

/** A section that is not a class: its title, what can be done and, when it has them, its tabs. */
export function Page<T extends string>({ title, actions, tabs, tab, onTab, children }: {
  title: string;
  actions?: ReactNode;
  tabs?: { value: T; label: string }[];
  tab?: T;
  onTab?: (tab: T) => void;
  children: ReactNode;
}) {
  const menu = useContext(ShellMenuContext);
  const app = useAtomValue(appAtom);
  useEffect(() => {
    document.title = [title, app?.appName, "Zenith Dashboard"].filter(Boolean).join(" – ");
  }, [title, app]);
  return (
    <div className="page">
      <header className="page__head">
        {menu}
        <h1>{title}</h1>
        {actions ? <div className="page__actions">{actions}</div> : null}
      </header>
      {tabs && tabs.length > 1
        ? <div className="page__tabs"><Tabs label={title} items={tabs} value={tab} onValueChange={(v) => onTab?.(v as T)} /></div>
        : null}
      <div className="page__body">{children}</div>
    </div>
  );
}

/** Something loaded, or why it is not there: loading, failed, or absent from this Zenith. */
export function Loaded<T>({ of, reload, children }: {
  of: Resource<T>;
  reload: () => void;
  children: (data: T) => ReactNode;
}) {
  const c = coreTexts.useText();
  const t = tools.useText();
  if (of.data !== undefined && of.status !== "error") return children(of.data);
  if (of.status !== "error") return <Skeleton pattern="table" rows={6} columns={4} />;
  if (isMissing(of.error)) {
    return <EmptyState icon="information-circle" headingLevel={2} title={t("absent")} description={t("absentHint")} />;
  }
  return (
    <ErrorState
      title={c("loadFailed")}
      headingLevel={2}
      message={describeError(of.error, c)}
      retryLabel={c("retry")}
      onRetry={reload}
    />
  );
}

/** Says that a list was cut: Zenith gave as many as were asked for. */
export function LatestOnly({ rows, max }: { rows?: readonly unknown[]; max: number }) {
  const t = tools.useText();
  return (rows?.length ?? 0) >= max ? <p className="muted">{t("latestOnly", { n: max })}</p> : null;
}

export function Refresh({ onClick }: { onClick: () => void }) {
  const t = tools.useText();
  return <Button variant="ghost" icon="arrow-path" onClick={onClick}>{t("refresh")}</Button>;
}
