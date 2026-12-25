import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { type MouseEvent, type SyntheticEvent, useCallback, useMemo, useState } from "react";
import {
  Button,
  ContextMenu,
  DataTable,
  type DataTableColumn,
  EmptyState,
  IconButton,
  type MenuEntry,
  Skeleton,
  useToast,
} from "@zuccadev-labs/zuix/zui";
import { coreTexts, describeError } from "@core/i18n/core";
import { filterFromCell } from "@core/parse/filters";
import { type FieldType, type ParseObject, SERVER_FIELDS } from "@core/parse/types";
import { toText, typeOf } from "@core/parse/values";
import { localeAtom } from "@core/state/preferences";
import { texts } from "../../i18n";
import {
  appAtom,
  canWriteAtom,
  type Column,
  columnsAtom,
  fixedColumns,
  pointerKeysAtom,
  pointerLabelsAtom,
  dialogAtom,
  inspectedAtom,
  scriptsAtom,
  scriptsFor,
  rowsAtom,
  schemaAtom,
  selectionAtom,
  viewAtom,
  zenithAtom,
} from "../../state";
import { zen } from "../../i18n/zenith";
import { useSetView, useSlug } from "../../ui/navigation";
import { useValidators } from "../../ui/sandbox";
import { useNarrow } from "../../ui/use-narrow";
import { cell, type CellContext, isInline, typeLabel } from "./Cell";

const WIDTH: Partial<Record<FieldType, number>> = {
  Number: 120,
  Boolean: 110,
  Date: 215,
  Pointer: 240,
  Relation: 150,
  Object: 240,
  Array: 220,
  ACL: 220,
};
const SORTABLE: ReadonlySet<FieldType> = new Set(["String", "Number", "Boolean", "Date"]);

export function Grid() {
  const t = texts.useText();
  const c = coreTexts.useText();
  const { toast } = useToast();
  const store = useStore();
  const slug = useSlug();
  const narrow = useNarrow();
  const locale = useAtomValue(localeAtom);
  const schema = useAtomValue(schemaAtom)!;
  const zenith = useAtomValue(zenithAtom)!;
  const canWrite = useAtomValue(canWriteAtom);
  const z = zen.useText();
  const scripts = useAtomValue(scriptsAtom);
  const app = useAtomValue(appAtom)!;
  const rows = useAtomValue(rowsAtom);
  const patchRow = useSetAtom(rowsAtom);
  const [columns, setColumns] = useAtom(columnsAtom);
  const { data: labels } = useAtomValue(pointerLabelsAtom);
  const [pointerKeys, setPointerKeys] = useAtom(pointerKeysAtom);
  const [selection, select] = useAtom(selectionAtom);
  const view = useAtomValue(viewAtom);
  const setView = useSetView();
  const open = useSetAtom(dialogAtom);
  const { className, fields } = schema;
  const preference = app.columnPreference[className];

  const context = useMemo<CellContext>(() => ({
    t,
    slug,
    className,
    zenith,
    labels,
    files: canWrite,
    dates: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" }),
    edit: canWrite ? (row, field) => open({ kind: "value", className, row, field }) : null,
  }), [t, slug, className, zenith, labels, locale, canWrite, open]);

  const tableColumns = useMemo(() => {
    const fixed = narrow ? new Set<string>() : fixedColumns(columns);
    return columns.filter((x) => x.visible).map((column): DataTableColumn<ParseObject> => {
      const { name } = column;
      const field = fields[name]!;
      const inline = canWrite && !SERVER_FIELDS.has(name);
      const base: DataTableColumn<ParseObject> = {
        key: name,
        header: <span title={typeLabel(field, t)}>{name}</span>,
        pinned: fixed.has(name) ? "start" : undefined,
        width: `${column.width ?? WIDTH[field.type] ?? 200}px`,
        resizable: true,
        minWidth: 72,
        sortable: SORTABLE.has(field.type) && !preference?.find((p) => p.name === name)?.preventSort,
        accessor: (row) => toText(row[name]),
        align: field.type === "Number" ? "end" : undefined,
        mono: name === "objectId" || field.type === "Pointer" || field.type === "Object" || field.type === "Array",
        render: (row) => cell(name, field, row, context),
      };
      if (name === "objectId") {
        base.width = `${column.width ?? (narrow ? 150 : 260)}px`;
        base.render = (row) => (
          <span className="cell-id">
            <span className="dash-clip">{row.objectId}</span>
            <IconButton
              size="xs"
              icon={canWrite ? "pencil" : "eye"}
              label={t(canWrite ? "editRow" : "viewRow", { id: row.objectId })}
              onClick={() => open({ kind: "object", className, mode: "edit", row })}
            />
          </span>
        );
        return base;
      }
      if (!inline) return base;
      if (field.type === "Boolean") {
        return {
          ...base,
          editable: true,
          editor: "select",
          options: [{ value: "", label: t("noValue") }, { value: "true", label: "true" }, { value: "false", label: "false" }],
          editValue: (row) => toText(row[name]),
        };
      }
      if (field.type === "Number" || field.type === "String") {
        return {
          ...base,
          editable: (row) => isInline(field, row[name]),
          // A decimal comma or an exponent is text for the browser's own number field.
          editor: "text",
          editValue: (row) => toText(row[name]),
          validate: (value) => field.type === "Number" && value.trim() && !Number.isFinite(Number(value)) ? t("invalid_number") : null,
        };
      }
      return base;
    });
  }, [columns, fields, t, canWrite, preference, context, narrow, open, className]);

  const save = useCallback(async (row: ParseObject, name: string, text: string) => {
    const field = store.get(schemaAtom)!.fields[name]!;
    if (text === toText(row[name])) return;
    const empty = !text.trim() && field.type !== "String";
    const value = empty ? { __op: "Delete" } : field.type === "Number" ? Number(text) : field.type === "Boolean" ? text === "true" : text;
    try {
      patchRow({ ...row, ...(await update(zenith, className, row, { [name]: value })) });
    } catch (e) {
      return describeError(e, c);
    }
  }, [store, zenith, className, patchRow, c]);

  const validators = useValidators(scripts.some((s) => s.classes.some((c) => c.fields?.some((f) => f.validator))));

  /** The cell the context menu was opened on. */
  const [target, setTarget] = useState<{ row?: ParseObject; name?: string } | null>(null);
  const aim = (e: MouseEvent) => {
    const at = e.target as Element;
    const head = at.closest("th")?.getAttribute("data-key");
    if (head && fields[head]) return setTarget({ name: head });
    const id = at.closest("tr")?.getAttribute("data-row-key");
    const row = store.get(rowsAtom).data?.find((r) => r.objectId === id);
    const name = at.closest("td")?.getAttribute("data-col") ?? undefined;
    setTarget(row ? { row, name: name && fields[name] ? name : undefined } : null);
    if (row && name) validators.check(scriptsFor(scripts, className, name).flatMap((s) => s.validator ?? []), row[name]);
  };

  const inspect = (e: SyntheticEvent) => {
    const id = (e.target as Element).closest("tr")?.getAttribute("data-row-key");
    if (id) store.set(inspectedAtom, className, id);
  };

  /** zuix's grid opens a cell's editor with the keyboard only: a double click presses F2 on it. */
  const editCell = (e: MouseEvent) => {
    const td = (e.target as Element).closest<HTMLElement>("td[data-editable]");
    if (!td || td.hasAttribute("data-editing")) return;
    td.focus();
    td.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }));
  };

  const copy = (text: string) =>
    navigator.clipboard.writeText(text).then(
      () => toast({ title: t("copied"), intent: "success" }),
      () => toast({ title: t("copyFailed"), intent: "danger" }),
    );

  /** Of a column's header. The same is in the dialog of the columns, for the keyboard. */
  const columnMenu = (name: string): MenuEntry[] => {
    const isLast = columns.find((x) => x.last)?.name === name;
    return [
      {
        id: "fix",
        label: isLast ? t("unfixColumns") : t("fixUpTo", { name }),
        icon: "view-columns",
        disabled: narrow,
        onSelect: () => setColumns(columns.map(({ last: _last, ...x }) => (x.name === name && !isLast ? { ...x, last: true } : x))),
      },
      {
        id: "hide",
        label: t("hideColumn", { name }),
        icon: "eye-slash",
        disabled: columns.filter((x) => x.visible).length === 1,
        onSelect: () => setColumns(columns.map((x) => (x.name === name ? { ...x, visible: false } : x))),
      },
      ...(["ACL", "Relation"].includes(fields[name]!.type) ? [] : [{
        id: "pointer-key",
        label: t("standsInPointers", { name, className }),
        icon: "link" as const,
        disabled: (pointerKeys?.[className] ?? "objectId") === name,
        onSelect: () => {
          const { [className]: _now, ...rest } = pointerKeys ?? {};
          setPointerKeys(name === "objectId" ? rest : { ...rest, [className]: name });
        },
      }]),
    ];
  };

  const menu = (): MenuEntry[] => {
    if (!target) return [{ id: "none", label: t("noRowHere"), disabled: true }];
    const { row, name } = target;
    if (!row) return columnMenu(name!);
    const items: MenuEntry[] = [];
    if (name) {
      const field = fields[name]!;
      const value = row[name];
      const same = filterFromCell(name, field, row);
      const editable = canWrite && !SERVER_FIELDS.has(name) && field.type !== "Relation";
      items.push({ type: "label", label: name });
      if (editable) {
        items.push({ id: "edit", label: t("editValue"), icon: "pencil", onSelect: () => open({ kind: "value", className, row, field: name }) });
      }
      if (typeOf(value) !== null) {
        items.push({ id: "copy", label: t("copyValue"), icon: "clipboard", onSelect: () => void copy(toText(value)) });
      }
      if (same) {
        items.push({
          id: "filter",
          label: t("filterBySame"),
          icon: "funnel",
          onSelect: () => setView({ filters: [...view.filters.filter((f) => f.field !== name), same] }),
        });
      }
      if (editable && typeOf(value) !== null && !field.required && name !== "ACL") {
        items.push({
          id: "unset",
          label: t("clearValue"),
          icon: "x-mark",
          onSelect: () =>
            void update(zenith, className, row, { [name]: { __op: "Delete" } })
              .then((next) => patchRow(next), (e) => toast({ title: describeError(e, c), intent: "danger" })),
        });
      }
      items.push({ type: "separator" });
    }
    const pointed = `{"__type":"Pointer","className":"${className}","objectId":"${row.objectId}"}`;
    items.push(
      { id: "open", label: t(canWrite ? "editRowShort" : "viewRowShort"), icon: "pencil-square", onSelect: () => open({ kind: "object", className, mode: "edit", row }) },
      { id: "id", label: t("copyId"), icon: "clipboard", onSelect: () => void copy(row.objectId) },
      { id: "pointer", label: t("copyPointer"), icon: "link", onSelect: () => void copy(pointed) },
      { id: "json", label: t("copyJson"), icon: "document-duplicate", onSelect: () => void copy(JSON.stringify(row, null, 2)) },
    );
    if (className === "_User") {
      items.push({
        id: "sessions",
        label: t("seeSessions"),
        icon: "computer-desktop",
        onSelect: () => open({ kind: "sessions", userId: row.objectId, name: String(row.username ?? row.objectId) }),
      });
    }
    const offered = scriptsFor(scripts, className, name);
    if (offered.length) {
      items.push(
        { type: "separator" },
        { type: "label", label: z("scripts") },
        ...offered.map(({ script, validator }): MenuEntry => ({
          id: `script:${script.title}`,
          label: script.title,
          icon: "bolt",
          disabled: !!validator && !validators.allows(validator),
          onSelect: () => open({ kind: "script", script, className, ids: [row.objectId], field: name ?? "objectId" }),
        })),
        { type: "separator" },
      );
    }
    if (canWrite) {
      items.push(
        { id: "clone", label: t("cloneRow"), icon: "document-duplicate", onSelect: () => open({ kind: "object", className, mode: "clone", row }) },
        { type: "separator" },
        { id: "delete", label: t("deleteRow"), icon: "trash", danger: true, onSelect: () => open({ kind: "deleteRows", className, ids: [row.objectId] }) },
      );
    }
    return items;
  };

  if (!rows.data) {
    return rows.status === "error"
      ? <div className="browser__grid" />
      : <div className="browser__grid"><Skeleton pattern="table" rows={12} columns={5} /></div>;
  }

  const descending = view.order.startsWith("-");
  const filtered = view.filters.length > 0;
  return (
    <>
      {validators.frame}
      <ContextMenu label={t("rowActions")} items={menu()}>
        <div
          className="browser__grid"
          onContextMenuCapture={aim}
          onDoubleClick={editCell}
          onFocusCapture={inspect}
          onClickCapture={inspect}
          data-busy={rows.status === "loading" ? "" : undefined}
        >
          <DataTable
            rows={rows.data}
            columns={tableColumns}
            rowKey={(r) => r.objectId}
            caption={className}
            captionHidden
            density="compact"
            framed={false}
            fixed
            stickyHeader
            grid
            virtualize={rows.data.length > 60}
            selectable
            selectedKeys={selection}
            onSelectionChange={(keys) => select(keys.map(String))}
            selectRowLabel={(r) => t("selectRow", { id: r.objectId })}
            manualSort
            sort={{ key: view.order.replace("-", ""), direction: descending ? "desc" : "asc" }}
            onSortChange={(s) => setView({ order: s ? `${s.direction === "desc" ? "-" : ""}${s.key}` : "-createdAt" })}
            reorderable
            onColumnOrderChange={(order) => setColumns(reorder(columns, order))}
            onColumnResize={(name, width) => setColumns(columns.map((x) => (x.name === name ? { ...x, width: Math.round(width) } : x)))}
            onCellEdit={({ row, key, value }) => save(row, key, value)}
            empty={
              <EmptyState
                size="sm"
                headingLevel={2}
                icon={filtered ? "funnel" : "table-cells"}
                title={t(filtered ? "nothingMatches" : view.relation ? "relationEmpty" : "classEmpty")}
                description={filtered || !canWrite || view.relation ? undefined : t("classEmptyHint")}
                action={filtered
                  ? <Button onClick={() => setView({ filters: [], match: "all" })}>{t("clearFilters")}</Button>
                  : undefined}
              />
            }
          />
        </div>
      </ContextMenu>
    </>
  );
}

/** Puts the visible columns in the new order; the hidden ones keep their place after the one before them. */
export function reorder(columns: readonly Column[], order: readonly string[]): Column[] {
  const byName = new Map(columns.map((c) => [c.name, c]));
  const next = order.flatMap((n) => byName.get(n) ?? []);
  columns.forEach((c, i) => {
    if (order.includes(c.name)) return;
    const before = columns.slice(0, i).reverse().find((x) => next.includes(x));
    next.splice(before ? next.indexOf(before) + 1 : 0, 0, c);
  });
  return next;
}

/** Writes some fields and gives the row as it is now, without the ones it lost. */
export async function update(
  zenith: CellContext["zenith"],
  className: string,
  row: ParseObject,
  changes: Record<string, unknown>,
): Promise<ParseObject> {
  const answer = await zenith.update(className, row.objectId, changes);
  const next: ParseObject = { ...row };
  for (const [name, value] of Object.entries(changes)) {
    if (value && typeof value === "object" && (value as { __op?: string }).__op === "Delete") delete next[name];
    else next[name] = value;
  }
  return { ...next, ...answer, objectId: row.objectId };
}
