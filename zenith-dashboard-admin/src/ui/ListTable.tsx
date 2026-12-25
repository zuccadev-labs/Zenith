import { type ReactNode, useEffect } from "react";
import { DataTable, type DataTableColumn } from "@zuccadev-labs/zuix/zui";
import type { Resource } from "@core/state/resource";
import { useFormat } from "../format";
import { type Page, PAGE } from "./list";
import { Loaded } from "./Loaded";

/** A list that Zenith gives page by page. */
export function ListTable<T>({ list, reload, page, onPage, caption, rowKey, columns, empty, rows = 8 }: {
  list: Resource<Page<T>>;
  reload: () => void;
  page: number;
  onPage: (page: number) => void;
  caption: string;
  rowKey: (row: T) => string;
  columns: DataTableColumn<T>[];
  empty: ReactNode;
  /** The lines of the outline while it loads. */
  rows?: number;
}) {
  const { locale } = useFormat();
  const last = Math.max(1, Math.ceil((list.data?.count ?? 0) / PAGE));
  // The last one on the last page was removed.
  useEffect(() => {
    if (list.status === "ready" && page > last) onPage(last);
  }, [list.status, page, last, onPage]);
  return (
    <Loaded of={list} reload={reload} rows={rows}>
      {(data) =>
        data.count === 0 ? empty : (
          <div className="book" aria-busy={list.status === "loading"}>
            <DataTable
              framed
              caption={caption}
              captionHidden
              locale={locale}
              rows={data.results}
              rowKey={rowKey}
              {...(data.count > PAGE ? { manualPagination: true, pageSize: PAGE, page, rowCount: data.count, onPageChange: onPage } : {})}
              columns={columns}
            />
          </div>
        )}
    </Loaded>
  );
}
