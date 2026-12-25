import { useAtom, useStore, type WritableAtom } from "jotai";
import { useCallback } from "react";
import { DataTable, type DataTableColumn, EmptyState, type MenuEntry, useToast } from "@zuccadev-labs/zuix/zui";
import type { IconName } from "@zuccadev-labs/zuix/zicon";
import { coreTexts, describeError } from "@core/i18n/core";
import type { Resource } from "@core/state/resource";
import { type Dialog, dialogAtom, operatorAtom } from "../../state";
import { Loaded } from "../../ui/Page";
import { RowMenu } from "../../ui/RowMenu";

interface Notice {
  title: string;
  intent: "success" | "warning" | "danger";
}
export type Reloadable = WritableAtom<Resource<unknown>, [], void>;

/** Changes something in Zenith, reloads the lists it touches and says how it went. */
export function useOperate() {
  const store = useStore();
  const c = coreTexts.useText();
  const { toast } = useToast();
  return useCallback(
    async <T,>(route: string, method: string, o: { body?: unknown; done?: string | ((data: T) => string | Notice); reload?: Reloadable[] } = {}) => {
      try {
        const data = await store.get(operatorAtom)!.call<T>(route, { method, body: method === "DELETE" ? undefined : o.body ?? {} });
        const said = typeof o.done === "function" ? o.done(data) : o.done;
        if (said) toast(typeof said === "string" ? { title: said, intent: "success" } : said);
        for (const a of o.reload ?? []) store.set(a);
        return data;
      } catch (e) {
        toast({ title: describeError(e, c), intent: "danger" });
        return undefined;
      }
    },
    [store, c, toast],
  );
}

/** The same call for a dialog, which shows its own error. */
export function useCall() {
  const store = useStore();
  return useCallback(
    async <T,>(route: string, method: string, body?: unknown, reload: Reloadable[] = []): Promise<T> => {
      const data = await store.get(operatorAtom)!.call<T>(route, { method, body });
      for (const a of reload) store.set(a);
      return data;
    },
    [store],
  );
}

export const useOpen = () => {
  const store = useStore();
  return useCallback((dialog: Dialog | null) => store.set(dialogAtom, dialog), [store]);
};

export interface Empty {
  icon: IconName;
  title: string;
  description?: string;
}

/** A list of the server as a table: loading, failed, empty or its rows, each with its menu. */
export function Listing<T>({ atom, caption, columns, rowKey, menu, nameOf, empty }: {
  atom: WritableAtom<Resource<T[]>, [], void>;
  caption: string;
  columns: DataTableColumn<T>[];
  rowKey: (row: T) => string;
  /** What can be done with a row. An empty list shows no menu. */
  menu?: (row: T) => MenuEntry[];
  nameOf?: (row: T) => string;
  empty: Empty;
}) {
  const [resource, reload] = useAtom(atom);
  return (
    <Loaded of={resource} reload={reload}>
      {(rows) => <Rows {...{ rows, caption, columns, rowKey, menu, nameOf, empty }} />}
    </Loaded>
  );
}

export function Rows<T>({ rows, caption, columns, rowKey, menu, nameOf = rowKey, empty }: {
  rows: T[];
  caption: string;
  columns: DataTableColumn<T>[];
  rowKey: (row: T) => string;
  menu?: (row: T) => MenuEntry[];
  nameOf?: (row: T) => string;
  empty: Empty;
}) {
  if (!rows.length) return <EmptyState headingLevel={2} {...empty} />;
  return (
    <DataTable<T>
      caption={caption}
      captionHidden
      rows={rows}
      rowKey={rowKey}
      columns={[
        ...columns,
        ...(menu
          ? [{
            key: "menu",
            header: "",
            align: "end" as const,
            render: (row: T) => {
              const items = menu(row);
              return items.length ? <RowMenu name={nameOf(row)} items={items} /> : null;
            },
          }]
          : []),
      ]}
    />
  );
}
