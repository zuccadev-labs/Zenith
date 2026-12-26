/** One record: what it is, what can be done with it, what happened and what else belongs to it. */
import { type Atom, atom, useAtomValue, useSetAtom, type WritableAtom } from "jotai";
import { useState } from "react";
import {
  Badge,
  Button,
  ConfirmDialog,
  DescriptionList,
  EmptyState,
  IconButton,
  Item,
  ItemGroup,
  Table,
  useToast,
} from "@zuccadev-labs/zuix/zui";
import { ApiError } from "@core/api/client";
import { type Resource, resourceAtom } from "@core/state/resource";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { ownerOf, permissionsAtom, zenithAtom } from "../state";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useLinks } from "../ui/links";
import { useQuickTask } from "../ui/use-task";
import { type Book, type BookId, BOOKS, routeOf } from "./definitions";
import { Payments, useReloadPayments } from "./Billing";
import { ABOUT, History } from "./History";
import { RecordForm } from "./RecordForm";
import { mayManage, mayRead, type Page, placeAtom, recordAtom, type Row } from "./state";
import { FieldValue, RecordLink, useMoney, useRecordName, Value } from "./show";
import { MAIN, mainFor } from "./warehouses";
import { MovementsButton, ProductStock, WarehouseStock } from "./Stock";
import { Steps } from "./Steps";
import { bookTexts, fieldLabel } from "./texts";

/** What else belongs to a record: the list it is in and the field that points here. */
const RELATED: Partial<Record<BookId, [BookId, string][]>> = {
  accounts: [["contacts", "account"], ["deals", "account"], ["orders", "account"], ["invoices", "account"]],
  contacts: [["leads", "contact"], ["deals", "contact"]],
  suppliers: [["orders", "vendor"]],
  orders: [["invoices", "order"]],
  warehouses: [["orders", "warehouse"]],
};
const SHOWN = 5;
const relatedAtoms = new Map<string, WritableAtom<Resource<Page>, [], void>>();
const relatedAtom = (of: BookId, field: string) => {
  const key = `${of} ${field}`;
  const place = placeAtom as Atom<{ id: string | null } | null>;
  if (!relatedAtoms.has(key)) {
    relatedAtoms.set(
      key,
      resourceAtom<Page>((get, signal) => {
        const id = get(place)?.id;
        if (!id) return undefined;
        return get(zenithAtom)?.call<Page>(routeOf(BOOKS[of]), {
          // An order that names no warehouse is of the main one.
          query: { where: JSON.stringify({ [`${field}.objectId`]: field === "warehouse" && id === MAIN ? { $in: [MAIN, null] } : id }), order: "-createdAt", limit: SHOWN, count: 1 },
          signal,
        });
      }, (get) => `${ownerOf(get)}\0${get(place)?.id}`),
    );
  }
  return relatedAtoms.get(key)!;
};

function Related({ of, field }: { of: BookId; field: string }) {
  const t = bookTexts.useText();
  const c = texts.useText();
  const money = useMoney();
  const recordName = useRecordName();
  const book = BOOKS[of];
  const state = useAtomValue(relatedAtom(of, field));
  const reload = useSetAtom(relatedAtom(of, field));
  if (state.data?.count === 0) return null;
  return (
    <section className="panel">
      <h2>{c(of)}</h2>
      <Loaded of={state} reload={reload} rows={2}>
        {(page) => (
          <>
            <ItemGroup divided aria-label={c(of)}>
              {page.results.map((r) => (
                <Item
                  key={r.objectId}
                  size="sm"
                  title={<RecordLink book={book} id={r.objectId}>{recordName(book, r, page.names)}</RecordLink>}
                  description={money(r.amount ?? r.total ?? r.value, r.currency) || String(r.title ?? r.email ?? "") || undefined}
                  meta={<Value of={r.stage ?? r.status} />}
                />
              ))}
            </ItemGroup>
            {page.count > page.results.length ? <p className="quiet">{t("andMore", { n: page.count - page.results.length })}</p> : null}
          </>
        )}
      </Loaded>
    </section>
  );
}

function LinesTable({ book, row }: { book: Book; row: Row }) {
  const t = bookTexts.useText();
  const f = useFormat();
  const money = useMoney();
  const field = book.fields.find((x) => x.kind === "items" || x.kind === "lines");
  if (!field) return null;
  const rows = (row[field.name] as Record<string, unknown>[] | undefined) ?? [];
  const label = fieldLabel(t, book.id, field.name);
  return (
    <section className="panel">
      <h2>{label}</h2>
      <Table caption={label} captionHidden>
        <thead>
          <tr>
            <th scope="col">{t(field.kind === "items" ? "product" : "concept")}</th>
            <th scope="col" className="end">{t("quantity")}</th>
            <th scope="col" className="end">{t("price")}</th>
            <th scope="col" className="end">{t("taxPercent")}</th>
            <th scope="col" className="end">{t("amountOf")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              <th scope="row">
                {r.product
                  ? (
                    <RecordLink book={BOOKS.products} id={(r.product as { objectId: string }).objectId}>
                      {String(r.name ?? "") || t("noName")}
                    </RecordLink>
                  )
                  : String(r.description ?? r.name ?? "")}
              </th>
              <td className="end figure">{f.number(Number(r.qty ?? 0))}</td>
              <td className="end figure">{money(Number(r.price ?? 0), row.currency)}</td>
              <td className="end figure">{f.number(Number(r.tax ?? 0))}</td>
              <td className="end figure">{money(Number(r.qty ?? 0) * Number(r.price ?? 0), row.currency)}</td>
            </tr>
          ))}
        </tbody>
      </Table>
      <dl className="totals">
        {([
          "subtotal",
          "tax",
          "total",
          ...(row.paidAmount ? ["paidAmount" as const] : []),
          ...(row.refundedAmount ? ["refundedAmount" as const] : []),
          ...(row.paidAmount && row.pendingAmount ? ["pendingAmount" as const] : []),
        ] as const).map((k) => (
          <div key={k} data-total={k === "total" || k === "pendingAmount" || undefined}>
            <dt>{t(`f_${k}`)}</dt>
            <dd className="figure">{money(Number(row[k] ?? 0), row.currency)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Record({ book, row: read }: { book: Book; row: Row }) {
  const t = bookTexts.useText();
  const c = texts.useText();
  const links = useLinks();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const permissions = useAtomValue(permissionsAtom);
  const reload = useSetAtom(recordAtom);
  const reloadPayments = useReloadPayments();
  const recordName = useRecordName();
  const [editing, setEditing] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const main = useAtomValue(mainFor(book)).data;
  // An order that names no warehouse leaves from the main one, or comes into it.
  const row: Row = book.id === "orders" && main && !read.warehouse
    ? {
      ...read,
      warehouse: { className: BOOKS.warehouses.className, objectId: MAIN },
      names: { ...read.names, [BOOKS.warehouses.className]: { [MAIN]: String(main.name ?? "") } },
    }
    : read;
  const name = recordName(book, row);
  const manages = mayManage(permissions, book);
  // An order or an invoice is closed once it leaves the drafts; what Zenith wrote is not anyone's to change.
  const closed = (book.id === "orders" || book.id === "invoices") ? row.status !== "draft" : row.type === "system";
  const remove = useQuickTask(async () => {
    await zenith.call(routeOf(book, row.objectId), { method: "DELETE" });
    toast({ title: t("deleted", { name }), intent: "success" });
    links.go(book.id);
  });
  const lines = book.fields.some((x) => x.kind === "items" || x.kind === "lines");
  const state = book.fields.find((x) => x.name === "status" || x.name === "stage");
  const items = book.fields
    .filter((x) => x.name !== book.title && x !== state && !["items", "lines"].includes(x.kind))
    .filter((x) => !(lines && x.kind === "money"))
    .filter((x) => {
      const v = row[x.name];
      return v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length);
    })
    .map((x) => ({
      key: x.name,
      term: fieldLabel(t, book.id, x.name),
      description: <FieldValue field={x} row={row} names={row.names} />,
    }));
  const related = (RELATED[book.id] ?? []).filter(([other]) => mayRead(permissions, BOOKS[other]));
  const history = !!ABOUT[book.id] && mayRead(permissions, BOOKS.activities);
  return (
    <Screen
      wide
      title={name}
      above={<a className="z-link" {...links.to(book.id)}>{c(book.id)}</a>}
      beside={state ? <>{row.isDefault ? <Badge tone="info">{t("mainOne")}</Badge> : null}<Value of={row[state.name]} /></> : null}
      actions={
        <div className="dash-row">
          <Steps
            book={book}
            row={row}
            onDone={() => {
              reload();
              reloadPayments();
            }}
          />
          {manages && !closed ? <Button icon="pencil" onClick={() => setEditing(true)}>{t("edit")}</Button> : null}
          {manages && book.canDelete
            ? <IconButton icon="trash" variant="ghost" label={c("deleteNamed", { name })} onClick={() => setLeaving(true)} />
            : null}
        </div>
      }
    >
      <div className={`record${book.id === "warehouses" ? " record--list" : ""}`}>
        <div className="record__main">
          <LinesTable book={book} row={row} />
          {book.id === "warehouses" ? <WarehouseStock key={row.objectId} row={row} /> : null}
          {book.id === "invoices" && row.status !== "draft" ? <Payments row={row} /> : null}
          <section className="panel">
            <h2>{t("details")}</h2>
            <DescriptionList divided items={items} />
            {row.isDefault ? <p className="quiet">{t("mainHint")}</p> : null}
            {book.id === "orders" && ["fulfilling", "fulfilled"].includes(String(row.status))
              ? <div className="dash-row"><MovementsButton of={{ orderId: row.objectId, order: name }} /></div>
              : null}
          </section>
        </div>
        {history || related.length || book.id === "products"
          ? (
            <div className="record__side">
              {book.id === "products" ? <ProductStock key={row.objectId} row={row} /> : null}
              {history ? <History key={row.objectId} of={book.id} id={row.objectId} /> : null}
              {related.map(([of, field]) => <Related key={`${of} ${field}`} of={of} field={field} />)}
            </div>
          )
          : null}
      </div>
      {editing
        ? (
          <RecordForm
            book={book}
            row={row}
            names={row.names}
            onClose={() => setEditing(false)}
            onDone={() => {
              setEditing(false);
              reload();
            }}
          />
        )
        : null}
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        intent="danger"
        title={t("deleteTitle", { name })}
        description={t("deleteHint")}
        confirmLabel={t("delete")}
        cancelLabel={c("cancel")}
        onConfirm={() => void remove.start()}
      />
    </Screen>
  );
}

const missingAtom = atom((get) => {
  const { status, error } = get(recordAtom);
  return status === "error" && error instanceof ApiError && error.status === 404;
});

export default function RecordPage({ book }: { book: Book }) {
  const t = bookTexts.useText();
  const c = texts.useText();
  const links = useLinks();
  const record = useAtomValue(recordAtom);
  const reload = useSetAtom(recordAtom);
  if (useAtomValue(missingAtom)) {
    return (
      <Screen title={c(book.id)}>
        <EmptyState
          icon={book.icon}
          headingLevel={2}
          title={t("gone")}
          description={t("goneHint")}
          action={<Button onClick={() => links.go(book.id)}>{t("backTo", { list: c(book.id) })}</Button>}
        />
      </Screen>
    );
  }
  if (!record.data) return <Screen title={c(book.id)}><Loaded of={record} reload={reload} rows={6}>{() => null}</Loaded></Screen>;
  return <Record key={record.data.objectId} book={book} row={record.data} />;
}
