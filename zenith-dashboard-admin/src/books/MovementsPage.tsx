/** Every change of the stock: what moved, from where to where, why and who did it. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { type ReactNode, useCallback } from "react";
import { Badge, Button, Chip, EmptyState, Field, NativeSelect } from "@zuccadev-labs/zuix/zui";
import { dateOf, useFormat } from "../format";
import { texts } from "../i18n";
import { ListTable } from "../ui/ListTable";
import { Screen } from "../ui/Screen";
import { type Book, BOOKS } from "./definitions";
import { RecordPicker } from "./Picker";
import { nameOf, type Pointer } from "./state";
import { RecordLink, useMoment, useRecordName } from "./show";
import { mainAtom, type Movement, MOVEMENTS, movementsAtom, movementsViewAtom, NO_FILTERS } from "./warehouses";
import { bookTexts } from "./texts";

const TONES = { initial: "neutral", adjustment: "warning", transfer: "info", sale: "accent", purchase: "success", undo: "neutral" } as const;

export default function MovementsPage() {
  const t = bookTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const moment = useMoment();
  const recordName = useRecordName();
  const [view, setView] = useAtom(movementsViewAtom);
  const list = useAtomValue(movementsAtom);
  const reload = useSetAtom(movementsAtom);
  const main = useAtomValue(mainAtom);
  const several = !!main.data || main.status === "error";
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  const filtered = !!(view.type || view.productId || view.warehouseId || view.orderId);
  const clear = () => setView(NO_FILTERS);
  const names = list.data?.names;
  const signed = new Intl.NumberFormat(f.locale, { signDisplay: "exceptZero", maximumFractionDigits: 3 });
  /** The way to what Zenith gives a name for. */
  const link = (book: Book, to: Pointer | undefined, otherwise = ""): ReactNode => {
    const name = nameOf(to, names);
    return to && name ? <RecordLink book={book} id={to.objectId}>{name}</RecordLink> : otherwise || null;
  };
  return (
    <Screen wide title={c("movements")}>
      <div className="stack">
        <p className="quiet">{t("movementsHint")}</p>
        <search className="filters filters--stacked">
          <Field label={t("product")}>
            <RecordPicker
              to="products"
              value={view.productId || null}
              label={view.product}
              placeholder={t("any")}
              onChange={(id, row) => setView({ productId: id ?? "", product: row ? recordName(BOOKS.products, row) : "" })}
            />
          </Field>
          {several
            ? (
              <Field label={t("f_warehouse")}>
                <RecordPicker
                  to="warehouses"
                  value={view.warehouseId || null}
                  label={view.warehouse}
                  placeholder={t("any")}
                  onChange={(id, row) => setView({ warehouseId: id ?? "", warehouse: row ? recordName(BOOKS.warehouses, row) : "" })}
                />
              </Field>
            )
            : null}
          <Field label={t("whatMoved")}>
            <NativeSelect
              name="type"
              value={view.type}
              onChange={(e) => setView({ type: e.target.value })}
              options={[{ value: "", label: t("any") }, ...MOVEMENTS.map((m) => ({ value: m, label: t(`mv_${m}`) }))]}
            />
          </Field>
          {view.orderId
            ? (
              <Chip onRemove={() => setView({ orderId: "", order: "" })} removeLabel={t("clearFilters")}>
                {t("ofOrder", { number: view.order })}
              </Chip>
            )
            : null}
          {filtered ? <Button variant="ghost" onClick={clear}>{t("clearFilters")}</Button> : null}
        </search>
        <ListTable<Movement>
          list={list}
          reload={reload}
          page={view.page}
          onPage={goTo}
          caption={c("movements")}
          rowKey={(m) => m.objectId}
          empty={
            <EmptyState
              icon={filtered ? "magnifying-glass" : "arrows-up-down"}
              headingLevel={2}
              title={t(filtered ? "noMatches" : "noMovements")}
              description={t(filtered ? "noMatchesHint" : "noMovementsHint")}
              action={filtered ? <Button onClick={clear}>{t("clearFilters")}</Button> : undefined}
            />
          }
          columns={[
            {
              key: "product",
              header: t("product"),
              pinned: "start",
              render: (m) => <span className="book__name"><RecordLink book={BOOKS.products} id={m.product.objectId}>{m.productName || t("noName")}</RecordLink></span>,
            },
            { key: "type", header: t("whatMoved"), render: (m) => <Badge tone={TONES[m.type] ?? "neutral"}>{t(`mv_${m.type}`)}</Badge> },
            {
              key: "qty",
              header: t("unitsMoved"),
              align: "end",
              render: (m) => <span className="figure">{m.type === "transfer" ? f.number(m.qty) : signed.format(m.change)}</span>,
            },
            ...(several
              ? [
                { key: "from", header: t("leavesFrom"), render: (m: Movement) => link(BOOKS.warehouses, m.from) },
                { key: "to", header: t("arrivesAt"), render: (m: Movement) => link(BOOKS.warehouses, m.to) },
              ]
              : []),
            {
              key: "when",
              header: t("when"),
              render: (m) => <time className="figure" dateTime={dateOf(m.createdAt)?.toISOString()}>{moment(m.createdAt)}</time>,
            },
            { key: "why", header: t("why"), render: (m) => m.order ? link(BOOKS.orders, m.order, m.reason) : m.reason },
            { key: "who", header: t("whoDid"), render: (m) => nameOf(m.user, names) || null },
          ]}
        />
      </div>
    </Screen>
  );
}
