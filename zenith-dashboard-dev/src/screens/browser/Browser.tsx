import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useContext, useEffect } from "react";
import { Navigate } from "react-router";
import {
  Alert,
  Badge,
  Button,
  Chip,
  EmptyState,
  ErrorState,
  IconButton,
  Menu,
  type MenuEntry,
  Skeleton,
} from "@zuccadev-labs/zuix/zui";
import { coreTexts, describeError } from "@core/i18n/core";
import { localeAtom } from "@core/state/preferences";
import { texts } from "../../i18n";
import {
  appAtom,
  assumedSchemaAtom,
  browsingAsAtom,
  canEditSchemaAtom,
  canShareAtom,
  canWriteAtom,
  classGroupsAtom,
  classNameAtom,
  countAtom,
  dialogAtom,
  fieldsOfAtom,
  filterEditorAtom,
  reloadRowsAtom,
  rowsAtom,
  savedFiltersAtom,
  schemaAtom,
  schemasAtom,
  uniqueAtom,
  viewAtom,
} from "../../state";
import { AppLink } from "../../ui/AppLink";
import { classPath, useSetView, useSlug } from "../../ui/navigation";
import { ShellMenuContext } from "../../ui/shell-menu";
import { exportSchema } from "./export";
import { FilterEditor } from "./FilterEditor";
import { describeFilter } from "./filter-text";
import { Footer } from "./Footer";
import { Grid } from "./Grid";
import { Identity } from "./Identity";
import { GraphPanel, GraphToggle } from "./GraphPanel";
import { InfoPanel, InfoToggle } from "./InfoPanel";
import { zen } from "../../i18n/zenith";
import { UniqueValues } from "./UniqueValues";
import { useShortcuts } from "./use-shortcuts";
import { SelectionBar } from "./SelectionBar";

export default function Browser() {
  const t = texts.useText();
  const c = coreTexts.useText();
  const menu = useContext(ShellMenuContext);
  const slug = useSlug();
  const className = useAtomValue(classNameAtom);
  const schemas = useAtomValue(schemasAtom);
  const reload = useSetAtom(schemasAtom);
  const schema = useAtomValue(schemaAtom);
  const groups = useAtomValue(classGroupsAtom);
  const app = useAtomValue(appAtom);

  useEffect(() => {
    document.title = [className, app?.appName, "Zenith Dashboard"].filter(Boolean).join(" – ");
  }, [className, app]);

  if (!schemas.data) {
    return (
      <div className="browser">
        <header className="browser__head">{menu}</header>
        {schemas.status === "error"
          ? (
            <div className="dash-center">
              <ErrorState
                title={c("loadFailed")}
                headingLevel={2}
                message={describeError(schemas.error, c)}
                retryLabel={c("retry")}
                onRetry={() => reload()}
              />
            </div>
          )
          : <Skeleton pattern="table" rows={12} columns={5} />}
      </div>
    );
  }
  if (!className) {
    const first = groups.own[0] ?? groups.system[0];
    return first ? <Navigate to={classPath(slug, first)} replace /> : null;
  }
  if (!schema) {
    return (
      <div className="browser">
        <header className="browser__head">{menu}</header>
        <div className="dash-center">
          <EmptyState
            icon="table-cells"
            headingLevel={2}
            title={t("classNotFound", { name: className })}
            description={t("classNotFoundHint")}
            action={<Button icon="arrow-path" onClick={() => reload()}>{t("refresh")}</Button>}
          />
        </div>
      </div>
    );
  }
  return <ClassView key={`${slug}/${className}`} />;
}

function ClassView() {
  const c = coreTexts.useText();
  const rows = useAtomValue(rowsAtom);
  const reload = useSetAtom(reloadRowsAtom);
  const editing = useAtomValue(filterEditorAtom);
  const unique = useAtomValue(uniqueAtom);
  const as = useAtomValue(browsingAsAtom);
  useShortcuts();
  return (
    <div className="browser" data-as-user={as ? "" : undefined}>
      <Head />
      {editing ? <FilterEditor /> : null}
      <Filters />
      {rows.status === "error"
        ? (
          <div className="browser__alert">
            <Alert
              tone="danger"
              role="alert"
              title={c("loadFailed")}
              actions={<Button size="sm" onClick={() => reload()}>{c("retry")}</Button>}
            >
              {describeError(rows.error, c)}
            </Alert>
          </div>
        )
        : null}
      <div className="browser__main">
        {unique ? <UniqueValues field={unique} /> : <Grid />}
        {unique ? null : <GraphPanel />}
        <InfoPanel />
      </div>
      {unique ? null : <><SelectionBar /><Footer /></>}
    </div>
  );
}

function Head() {
  const t = texts.useText();
  const z = zen.useText();
  const menu = useContext(ShellMenuContext);
  const locale = useAtomValue(localeAtom);
  const schema = useAtomValue(schemaAtom)!;
  const { className } = schema;
  const assumed = useAtomValue(assumedSchemaAtom);
  const { relation, filters } = useAtomValue(viewAtom);
  const count = useAtomValue(countAtom);
  const rows = useAtomValue(rowsAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const canEdit = useAtomValue(canEditSchemaAtom) && !assumed;
  const app = useAtomValue(appAtom)!;
  const as = useAtomValue(browsingAsAtom);
  const reload = useSetAtom(reloadRowsAtom);
  const open = useSetAtom(dialogAtom);
  const [editing, setEditing] = useAtom(filterEditorAtom);
  const system = className.startsWith("_");
  const canShare = useAtomValue(canShareAtom);
  const canExport = !app.preventDataExport;

  const more: MenuEntry[] = [
    { id: "columns", label: t("columns"), icon: "view-columns", onSelect: () => open({ kind: "columns" }) },
  ];
  if (canEdit) {
    more.push(
      { type: "separator" },
      { id: "fields", label: t("editFields"), icon: "table-cells", onSelect: () => open({ kind: "fields" }) },
      { id: "clp", label: t("permissions"), icon: "lock-closed", onSelect: () => open({ kind: "permissions" }) },
      { id: "indexes", label: t("indexes"), icon: "bars-3", onSelect: () => open({ kind: "indexes" }) },
    );
  }
  if (!relation && !as && canShare) {
    more.push({ id: "chart", label: z("chartThis"), icon: "chart-bar", onSelect: () => open({ kind: "view", view: { className, show: "bars" } }) });
  }
  more.push({ type: "separator" });
  if (canExport) {
    more.push(
      { id: "export", label: t("exportData"), icon: "arrow-down-tray", onSelect: () => open({ kind: "export" }) },
      { id: "schema", label: t("exportSchema"), icon: "document-duplicate", onSelect: () => exportSchema(schema) },
    );
  }
  if (canWrite && !system) {
    more.push({
      id: "import",
      label: t("importData"),
      icon: "arrow-up-tray",
      onSelect: () => open({ kind: "import" }),
    });
  }
  if (canWrite && !as && !system) {
    more.push(
      { type: "separator" },
      { id: "purge", label: t("deleteAllRows"), icon: "trash", danger: true, onSelect: () => open({ kind: "purge" }) },
    );
    if (canEdit && !schema.definedBy) {
      more.push({
        id: "drop",
        label: t("deleteClass"),
        icon: "x-circle",
        danger: true,
        onSelect: () => open({ kind: "deleteClass" }),
      });
    }
  }
  if (more.at(-1) && "type" in more.at(-1)! && (more.at(-1) as { type?: string }).type === "separator") more.pop();

  const total = count.data === undefined ? "" : new Intl.NumberFormat(locale).format(count.data);
  return (
    <header className="browser__head">
      {menu}
      <div className="browser__title">
        <h1 className="dash-clip" translate="no">{relation ? relation.key : className}</h1>
        <p className="browser__count" aria-live="polite">
          {relation
            ? (
              <>
                {t("relationOf", { name: className })}{" "}
                <AppLink
                  to={classPath(app.slug, relation.className, {
                    filters: [{ field: "objectId", constraint: "eq", compareTo: relation.objectId }],
                  })}
                >
                  {relation.className} <code>{relation.objectId}</code>
                </AppLink>
                {total ? ` (${total})` : null}
              </>
            )
            : count.data === undefined
            ? " "
            : t(filters.length ? "rowsFound" : "rows", { count: count.data })}
        </p>
      </div>
      <Identity />
      <div className="browser__actions">
        <IconButton
          icon="arrow-path"
          label={t("refresh")}
          loading={rows.status === "loading" && !!rows.data}
          onClick={() => reload()}
        />
        <Button
          icon="funnel"
          variant={filters.length ? "tonal" : "ghost"}
          aria-expanded={editing}
          onClick={() => setEditing(!editing)}
        >
          {t("filter")}
        </Button>
        <GraphToggle />
        <InfoToggle />
        <Menu
          label={t("moreActions")}
          items={more}
          trigger={<IconButton className="browser__more" icon="ellipsis-horizontal" label={t("moreActions")} />}
        />
        {canWrite
          ? relation
            ? (
              <Button variant="primary" icon="plus" onClick={() => open({ kind: "relate" })}>
                {t("addToRelation")}
              </Button>
            )
            : (
              <Button
                variant="primary"
                icon="plus"
                onClick={() => open({ kind: "object", className, mode: "add" })}
              >
                {t("addRow")}
              </Button>
            )
          : null}
      </div>
    </header>
  );
}

/** The filters in force, and the saved ones. */
function Filters() {
  const t = texts.useText();
  const locale = useAtomValue(localeAtom);
  const { className } = useAtomValue(schemaAtom)!;
  const { filters, match } = useAtomValue(viewAtom);
  const fieldsOf = useAtomValue(fieldsOfAtom);
  const [saved, change] = useAtom(savedFiltersAtom);
  const canShare = useAtomValue(canShareAtom);
  const setView = useSetView();
  const open = useSetAtom(dialogAtom);
  if (!filters.length && !saved.length) return null;
  const now = JSON.stringify([filters, filters.length > 1 ? match : "all"]);
  const active = saved.find((s) => JSON.stringify([s.filters, s.filters.length > 1 ? s.match : "all"]) === now);
  return (
    <div className="browser__filters">
      {saved.map((s) => (
        <Chip
          key={`${s.shared}:${s.name}`}
          icon="bookmark"
          selected={s === active}
          onClick={() => setView(s === active ? { filters: [], match: "all" } : { filters: s.filters, match: s.match })}
          onRemove={s.shared || !canShare ? undefined : () => change((list) => list.filter((x) => x.name !== s.name))}
          removeLabel={t("deleteSavedFilter", { name: s.name })}
        >
          {s.name}
        </Chip>
      ))}
      {active ? null : filters.map((f, i) => {
        const filter = describeFilter(f, fieldsOf(f.class ?? className)?.[f.field], t, locale);
        return (
          <Chip
            key={i}
            onRemove={() => setView({ filters: filters.filter((_, j) => j !== i) })}
            removeLabel={t("removeFilter", { filter })}
          >
            {filter}
          </Chip>
        );
      })}
      {!active && filters.length > 1 ? <Badge>{t(match === "any" ? "matchAny" : "matchAll")}</Badge> : null}
      {!active && filters.length
        ? (
          <>
            {canShare
              ? <Button size="sm" variant="ghost" icon="bookmark" onClick={() => open({ kind: "saveFilter" })}>{t("saveFilter")}</Button>
              : null}
            <Button size="sm" variant="ghost" onClick={() => setView({ filters: [], match: "all" })}>
              {t("clearFilters")}
            </Button>
          </>
        )
        : null}
    </div>
  );
}
