/** The stock on the page of a product and of a warehouse, and taking units from one warehouse to another. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useEffect, useState } from "react";
import { Badge, Button, EmptyState, Field, Input, Item, ItemGroup, NativeSelect, useToast } from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { permissionsAtom, zenithAtom } from "../state";
import { Figure } from "../ui/Figure";
import { Loaded } from "../ui/Loaded";
import { useLinks } from "../ui/links";
import { ListTable } from "../ui/ListTable";
import { Search } from "../ui/Search";
import { Ask } from "./Ask";
import { BOOKS, routeOf } from "./definitions";
import { mayManage, recordAtom, type Row } from "./state";
import { RecordLink } from "./show";
import {
  type Held,
  heldAtom,
  heldViewAtom,
  type MovementFilters,
  movementsViewAtom,
  type Moving,
  movingAtom,
  NO_FILTERS,
  type Place,
  placesAtom,
  transferProblems,
} from "./warehouses";
import { bookTexts } from "./texts";

const idOf = (p: Place) => p.warehouse.objectId;

/** The way to the movements of what is on screen. */
export function MovementsButton({ of }: { of: Partial<MovementFilters> }) {
  const t = bookTexts.useText();
  const links = useLinks();
  const setView = useSetAtom(movementsViewAtom);
  return (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => {
        setView({ ...NO_FILTERS, ...of });
        links.go("movements");
      }}
    >
      {t("seeMovements")}
    </Button>
  );
}

function usePlaceName() {
  const t = bookTexts.useText();
  return useCallback((p: Place) => p.warehouseName || t("noName"), [t]);
}

/** Which warehouse, with what each one has. */
export function PlaceSelect({ name, places, value, onChange, invalid, withStock }: {
  name: string;
  places: readonly Place[];
  value: string;
  onChange: (id: string) => void;
  invalid?: boolean;
  withStock?: boolean;
}) {
  const t = bookTexts.useText();
  const f = useFormat();
  const nameOf = usePlaceName();
  return (
    <NativeSelect
      name={name}
      block
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={value ? undefined : t("choose")}
      options={places.map((p) => ({
        value: idOf(p),
        label: withStock ? t("placeWith", { name: nameOf(p), n: f.number(p.quantity) }) : nameOf(p),
      }))}
      invalid={invalid}
    />
  );
}

function TransferForm({ moving, places, onClose, onDone }: { moving: Moving; places: Place[]; onClose: () => void; onDone: () => void }) {
  const t = bookTexts.useText();
  const f = useFormat();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const nameOf = usePlaceName();
  const leave = places.filter((p) => p.quantity > 0);
  const [from, setFrom] = useState(moving.from ?? (leave.length === 1 ? idOf(leave[0]!) : ""));
  // One that is switched off can be emptied, not filled.
  const arrive = places.filter((p) => p.status === "active" && idOf(p) !== from);
  const [chosen, setTo] = useState("");
  const to = arrive.some((p) => idOf(p) === chosen) ? chosen : arrive.length === 1 ? idOf(arrive[0]!) : "";
  const [units, setUnits] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const there = places.find((p) => idOf(p) === from);
  const problems = transferProblems({ from, to, units, reason }, places);
  const say = (field: keyof typeof problems) =>
    tried && problems[field] ? t(problems[field], { n: f.number(there?.quantity ?? 0) }) : undefined;
  return (
    <Ask
      title={t("transferNamed", { name: moving.name })}
      hint={t("transferHint")}
      action={t("transferDo")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (Object.keys(problems).length) return;
        await zenith.call(`${routeOf(BOOKS.products, moving.objectId)}/transfer`, {
          method: "POST",
          body: { fromWarehouseId: from, toWarehouseId: to, qty: units, reason: reason.trim() },
        });
        toast({ title: t("transferred", { n: f.number(units!), name: nameOf(places.find((p) => idOf(p) === to)!) }), intent: "success" });
        onDone();
      }}
    >
      <Field label={t("fromWarehouse")} required error={say("from")}>
        <PlaceSelect name="from" places={leave} value={from} onChange={setFrom} invalid={!!say("from")} withStock />
      </Field>
      <Field label={t("toWarehouse")} required error={say("to")}>
        <PlaceSelect name="to" places={arrive} value={to} onChange={setTo} invalid={!!say("to")} withStock />
      </Field>
      <Field label={t("units")} required error={say("units")}>
        <Figure kind="units" name="units" value={units} onChange={setUnits} invalid={!!say("units")} />
      </Field>
      <Field label={t("reason")} hint={t("transferReasonHint")} required error={say("reason")}>
        <Input name="reason" maxLength={300} value={reason} autoComplete="off" onChange={(e) => setReason(e.target.value)} invalid={!!say("reason")} />
      </Field>
    </Ask>
  );
}

/** The window of {@link movingAtom}: it opens once Zenith has said what there is in each warehouse. */
function Transfer({ onDone }: { onDone: () => void }) {
  const t = bookTexts.useText();
  const [moving, setMoving] = useAtom(movingAtom);
  const places = useAtomValue(placesAtom);
  const reload = useSetAtom(placesAtom);
  // Someone left the page with it open.
  useEffect(() => () => setMoving(null), [setMoving]);
  if (!moving) return null;
  const close = () => setMoving(null);
  if (!places.data) {
    return (
      <Ask title={t("transferNamed", { name: moving.name })} hint={t("transferHint")} action={t("goBack")} run={async () => close()} onClose={close}>
        <Loaded of={places} reload={reload} rows={3}>{() => null}</Loaded>
      </Ask>
    );
  }
  return (
    <TransferForm
      moving={moving}
      places={places.data}
      onClose={close}
      onDone={() => {
        close();
        reload();
        onDone();
      }}
    />
  );
}

/** What there is of a product in each warehouse. */
export function ProductStock({ row }: { row: Row }) {
  const t = bookTexts.useText();
  const f = useFormat();
  const nameOf = usePlaceName();
  const manages = mayManage(useAtomValue(permissionsAtom), BOOKS.products);
  const places = useAtomValue(placesAtom);
  const reload = useSetAtom(placesAtom);
  const setMoving = useSetAtom(movingAtom);
  const reloadRecord = useSetAtom(recordAtom);
  const name = String(row.name ?? "");
  return (
    <section className="panel" aria-labelledby="stock">
      <h2 id="stock">{t("whereItIs")}</h2>
      <Loaded of={places} reload={reload} rows={3}>
        {(all) => {
          const some = all.filter((p) => p.quantity !== 0);
          const rest = all.length - some.length;
          return (
            <>
              {all.length ? null : <p className="quiet">{t("oneStock", { n: f.number(Number(row.stockQty ?? 0)) })}</p>}
              {some.length
                ? (
                  <ItemGroup divided aria-label={t("whereItIs")}>
                    {some.map((p) => (
                      <Item
                        key={idOf(p)}
                        size="sm"
                        title={<RecordLink book={BOOKS.warehouses} id={idOf(p)}>{nameOf(p)}</RecordLink>}
                        description={p.status === "active" ? undefined : t("switchedOff")}
                        meta={<span className="figure">{f.number(p.quantity)}</span>}
                      />
                    ))}
                  </ItemGroup>
                )
                : null}
              {rest ? <p className="quiet">{t(some.length ? "emptyOnes" : "noneAnywhere", { n: rest })}</p> : null}
              <div className="dash-row">
                {manages && all.length > 1 && some.some((p) => p.quantity > 0)
                  ? <Button size="sm" icon="arrows-right-left" onClick={() => setMoving({ objectId: row.objectId, name })}>{t("transfer")}</Button>
                  : null}
                <MovementsButton of={{ productId: row.objectId, product: name }} />
              </div>
            </>
          );
        }}
      </Loaded>
      <Transfer onDone={reloadRecord} />
    </section>
  );
}

/** The products a warehouse has. */
export function WarehouseStock({ row }: { row: Row }) {
  const t = bookTexts.useText();
  const f = useFormat();
  const manages = mayManage(useAtomValue(permissionsAtom), BOOKS.warehouses);
  const [view, setView] = useAtom(heldViewAtom);
  const held = useAtomValue(heldAtom);
  const reload = useSetAtom(heldAtom);
  const setMoving = useSetAtom(movingAtom);
  const search = useCallback((q: string) => setView({ q }), [setView]);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  const name = String(row.name ?? "");
  const figure = (n: number) => <span className="figure">{f.number(n)}</span>;
  return (
    <section className="panel" aria-labelledby="stock">
      <div className="screen__head">
        <h2 id="stock">{t("whatItHas")}</h2>
        <MovementsButton of={{ warehouseId: row.objectId, warehouse: name }} />
      </div>
      <search className="filters">
        <Search value={view.q} label={t("searchStock", { name })} onChange={search} />
      </search>
      <ListTable<Held>
        list={held}
        reload={reload}
        page={view.page}
        onPage={goTo}
        caption={t("whatItHas")}
        rowKey={(p) => p.productId}
        rows={5}
        empty={
          <EmptyState
            icon={view.q ? "magnifying-glass" : "cube"}
            headingLevel={3}
            title={t(view.q ? "noMatches" : "emptyWarehouse")}
            description={t(view.q ? "noMatchesHint" : "emptyWarehouseHint")}
            action={view.q ? <Button onClick={() => setView({ q: "" })}>{t("clearFilters")}</Button> : undefined}
          />
        }
        columns={[
          {
            key: "name",
            header: t("product"),
            pinned: "start",
            render: (p) => (
              <span className="book__name">
                <RecordLink book={BOOKS.products} id={p.productId}>{p.name || t("noName")}</RecordLink>
              </span>
            ),
          },
          { key: "sku", header: t("f_sku"), render: (p) => p.sku },
          {
            key: "quantity",
            header: t("here"),
            align: "end",
            render: (p) => p.quantity < 0 ? <>{figure(p.quantity)} <Badge tone="danger">{t("belowZero")}</Badge></> : figure(p.quantity),
          },
          { key: "total", header: t("inAll"), align: "end", render: (p) => figure(p.total) },
          ...(manages
            ? [{
              key: "move",
              header: t("move"),
              align: "end" as const,
              render: (p: Held) =>
                p.quantity > 0
                  ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={t("transferNamed", { name: p.name })}
                      onClick={() => setMoving({ objectId: p.productId, name: p.name, from: row.objectId })}
                    >
                      {t("move")}
                    </Button>
                  )
                  : null,
            }]
            : []),
        ]}
      />
      <Transfer onDone={reload} />
    </section>
  );
}
