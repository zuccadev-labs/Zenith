/** One list of the business: search, filters, order, pages, files, and the way to each record. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  DataTable,
  EmptyState,
  Field,
  Menu,
  type MenuEntry,
  NativeSelect,
  SearchInput,
  SegmentedControl,
  useToast,
} from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { permissionsAtom } from "../state";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useLinks } from "../ui/links";
import { useQuickTask } from "../ui/use-task";
import { Board, boardViewAtom } from "./Board";
import { downloadCsv } from "./csv";
import { type Book, fieldOf } from "./definitions";
import { ImportDialog } from "./ImportDialog";
import { RecordForm } from "./RecordForm";
import { FieldValue, RecordLink, useRecordName } from "./show";
import { askerOf, LINKED, listAtoms, mayManage, PAGE, viewOf } from "./state";
import { bookTexts, fieldLabel, valueLabel } from "./texts";

const NUMBERS = new Set(["money", "number"]);

function Filters({ book, onBoard }: { book: Book; onBoard: boolean }) {
  const t = bookTexts.useText();
  const c = texts.useText();
  const [view, setView] = useAtom(viewOf(book.id));
  const [text, setText] = useState(view.q);
  // Someone removed the search from elsewhere on the page.
  const [seen, setSeen] = useState(view.q);
  if (seen !== view.q) {
    setSeen(view.q);
    setText(view.q);
  }
  useEffect(() => {
    if (text === view.q) return;
    const wait = setTimeout(() => setView({ q: text }), 300);
    return () => clearTimeout(wait);
  }, [text, view.q, setView]);
  const choose = (name: string, value: string) => setView({ filters: { ...view.filters, [name]: value } });
  const select = (name: string, label: string, options: { value: string; label: string }[]) => (
    <Field key={name} label={label} layout="inline">
      <NativeSelect
        block={false}
        value={view.filters[name] ?? ""}
        onChange={(e) => choose(name, e.target.value)}
        options={[{ value: "", label: t("any") }, ...options]}
      />
    </Field>
  );
  return (
    <search className="filters">
      <SearchInput
        value={text}
        onValueChange={setText}
        aria-label={t("searchIn", { list: c(book.id) })}
        placeholder={t("search")}
      />
      {book.filters.filter((name) => !(onBoard && name === "stage")).map((name) =>
        select(name, fieldLabel(t, book.id, name), fieldOf(book, name).choices!.map((v) => ({ value: v, label: valueLabel(t, v) })))
      )}
      {book.id === "activities"
        ? select("pending", t("show"), [{ value: "1", label: t("pendingOnly") }])
        : null}
      {book.id === "products" ? select("low", t("show"), [{ value: "1", label: t("lowOnly") }]) : null}
      {book.area === "crm" ? select("owner", t("f_owner"), [{ value: "me", label: t("managedByMe") }]) : null}
    </search>
  );
}

export default function BookPage({ book }: { book: Book }) {
  const t = bookTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const links = useLinks();
  const { toast } = useToast();
  const ask = useAtomValue(askerOf);
  const manages = mayManage(useAtomValue(permissionsAtom), book);
  const [view, setView] = useAtom(viewOf(book.id));
  const list = useAtomValue(listAtoms[book.id]);
  const reload = useSetAtom(listAtoms[book.id]);
  const [boardView, setBoardView] = useAtom(boardViewAtom);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const nameOf = useRecordName();
  // The board is for moving cards: who may only look has the list.
  const onBoard = book.id === "deals" && manages && boardView === "board";
  const filtered = !!view.q || Object.values(view.filters).some(Boolean);
  const total = list.data?.count ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  // The last one of a page was deleted: the page before is now the last.
  useEffect(() => {
    if (list.status === "ready" && view.page > pages) setView({ page: pages });
  }, [list.status, view.page, pages, setView]);
  const save = useQuickTask(async () => {
    const n = await downloadCsv(book, view, {
      ...ask!,
      onCut: () => toast({ title: t("linkedCut", { n: LINKED }), intent: "warning" }),
    }, t, c(book.id));
    toast({ title: t("exported", { n }), intent: "success" });
  });
  const more: MenuEntry[] = [
    { id: "export", label: t("exportCsv"), icon: "arrow-down-tray", onSelect: () => void save.start() },
    ...(book.imports && manages
      ? [{ id: "import", label: t("importCsv"), icon: "arrow-up-tray" as const, onSelect: () => setImporting(true) }]
      : []),
  ];
  const title = fieldOf(book, book.title);
  const [direction, key] = view.order.startsWith("-") ? ["desc" as const, view.order.slice(1)] : ["asc" as const, view.order];
  // Zenith works out what is pending when it answers: it cannot sort by it.
  const sortable = (kind: string, name = "") => !["link", "owner", "tags"].includes(kind) && name !== "pendingAmount";
  return (
    <Screen
      wide
      title={c(book.id)}
      actions={
        <div className="dash-row">
          {book.id === "deals" && manages
            ? (
              <SegmentedControl
                label={t("show")}
                value={boardView}
                onValueChange={(v) => setBoardView(v as "board" | "list")}
                items={[{ value: "board", label: t("board") }, { value: "list", label: t("list") }]}
              />
            )
            : null}
          <Menu
            label={t("more")}
            align="end"
            items={more}
            trigger={<Button icon="ellipsis-horizontal" loading={save.busy}>{t("more")}</Button>}
          />
          {manages ? <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>{t(`new_${book.id}`)}</Button> : null}
        </div>
      }
    >
      <Filters book={book} onBoard={onBoard} />
      {!onBoard && list.data?.cut ? <p className="quiet">{t("linkedCut", { n: LINKED })}</p> : null}
      {onBoard ? <Board /> : (
        <Loaded of={list} reload={reload} rows={8}>
          {(page) =>
            page.count === 0
              ? (
                <EmptyState
                  icon={filtered ? "magnifying-glass" : book.icon}
                  headingLevel={2}
                  title={t(filtered ? "noMatches" : "nothingYet")}
                  description={t(filtered ? "noMatchesHint" : `empty_${book.id}`)}
                  action={filtered
                    ? <Button onClick={() => setView({ q: "", filters: {} })}>{t("clearFilters")}</Button>
                    : manages
                    ? <Button variant="primary" onClick={() => setCreating(true)}>{t(`new_${book.id}`)}</Button>
                    : undefined}
                />
              )
              : (
                <div className="book" aria-busy={list.status === "loading"}>
                  <DataTable
                    framed
                    caption={c(book.id)}
                    captionHidden
                    locale={f.locale}
                    rows={page.results}
                    rowKey={(row) => row.objectId}
                    manualSort
                    sort={{ key, direction }}
                    onSortChange={(sort) => setView({ order: sort ? `${sort.direction === "desc" ? "-" : ""}${sort.key}` : book.order })}
                    manualPagination
                    pageSize={PAGE}
                    page={view.page}
                    rowCount={page.count}
                    onPageChange={(n) => setView({ page: n })}
                    columns={[
                      {
                        key: title.name,
                        header: fieldLabel(t, book.id, title.name),
                        sortable: sortable(title.kind),
                        pinned: "start",
                        render: (row) => (
                          <span className="book__name">
                            <RecordLink book={book} id={row.objectId}>{nameOf(book, row, page.names)}</RecordLink>
                            {row.isDefault ? <> <Badge tone="info">{t("mainOne")}</Badge></> : null}
                          </span>
                        ),
                      },
                      ...book.columns.map((name) => {
                        const field = fieldOf(book, name);
                        return {
                          key: name,
                          header: fieldLabel(t, book.id, name),
                          sortable: sortable(field.kind, name),
                          align: NUMBERS.has(field.kind) ? "end" as const : "start" as const,
                          render: (row: typeof page.results[number]) => <FieldValue field={field} row={row} names={page.names} plain />,
                        };
                      }),
                    ]}
                  />
                </div>
              )}
        </Loaded>
      )}
      {creating
        ? (
          <RecordForm
            book={book}
            onClose={() => setCreating(false)}
            onDone={(row) => {
              setCreating(false);
              links.go(`${book.id}/${encodeURIComponent(row.objectId)}`);
            }}
          />
        )
        : null}
      {importing ? <ImportDialog book={book} onClose={() => setImporting(false)} onDone={reload} /> : null}
    </Screen>
  );
}
