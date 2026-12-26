import { defineTexts } from "@core/i18n/index";
import type { ApiError } from "@core/api/client";
import type { Locale } from "@core/state/preferences";

/** Why the business part of Zenith says no, by the `reason` of its answer. */
const texts = defineTexts({
  not_enough_stock: "There is not enough stock.",
  short: "{name}: there are {there} and {asked} are needed.",
  productGone: "One of the products no longer exists.",
  order_busy: "This order is being carried out right now. Load it again in a moment.",
  wrong_state: "Its status has changed and this can no longer be done. Load it again to see it.",
  changed_meanwhile: "Somebody changed it at the same time. Load it again and repeat it.",
  warehouse_inactive: "The warehouse {name} is switched off.",
  main_warehouse: "The main warehouse cannot be switched off.",
  over_pending: "Only {pending} is left to pay.",
  over_held: "Only {held} can be given back.",
  partly_paid: "Part of it is paid. Give it back before you cancel it.",
  number_taken: "Another document already has the number {number}. Use another series.",
  series_used: "This series has already given a number, so its prefix and its start stay. Make another one.",
  prefix_taken: "Another series of the same kind has this prefix.",
  sku_taken: "Another product has the reference {sku}.",
}, {
  not_enough_stock: "No hay existencias suficientes.",
  short: "{name}: hay {there} y hacen falta {asked}.",
  productGone: "Uno de los productos ya no existe.",
  order_busy: "Este pedido se está completando ahora mismo. Vuelve a cargarlo en un momento.",
  wrong_state: "Su estado ha cambiado y esto ya no se puede hacer. Vuelve a cargarlo para verlo.",
  changed_meanwhile: "Alguien lo ha cambiado a la vez. Vuelve a cargarlo y repítelo.",
  warehouse_inactive: "El almacén {name} está desactivado.",
  main_warehouse: "El almacén principal no se puede desactivar.",
  over_pending: "Solo quedan {pending} por pagar.",
  over_held: "Solo se pueden devolver {held}.",
  partly_paid: "Una parte está pagada. Devuélvela antes de anularla.",
  number_taken: "Otro documento ya tiene el número {number}. Usa otra serie.",
  series_used: "Esta serie ya ha dado un número, así que su prefijo y su inicio se quedan. Crea otra.",
  prefix_taken: "Otra serie del mismo tipo tiene este prefijo.",
  sku_taken: "Otro producto tiene la referencia {sku}.",
});
type Key = Parameters<ReturnType<typeof texts.translate>>[0];
const REFUSALS: ReadonlySet<string> = new Set<Key>([
  "not_enough_stock",
  "order_busy",
  "wrong_state",
  "changed_meanwhile",
  "warehouse_inactive",
  "main_warehouse",
  "over_pending",
  "over_held",
  "partly_paid",
  "number_taken",
  "series_used",
  "prefix_taken",
  "sku_taken",
]);

interface Short {
  name: string | null;
  there: number | null;
  asked: number;
}

/** What the refusal means, or nothing when it is not one of these. */
export function refusal({ reason, detail }: ApiError, locale: Locale): string | undefined {
  if (!reason || !REFUSALS.has(reason)) return undefined;
  const t = texts.translate(locale);
  const figure = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 });
  const values = Object.fromEntries(
    Object.entries(detail).flatMap(([k, v]) => typeof v === "number" ? [[k, figure.format(v)]] : typeof v === "string" ? [[k, v]] : []),
  );
  const products = Array.isArray(detail.products) ? detail.products as Short[] : [];
  return [
    t(reason as Key, values),
    ...products.map((p) =>
      p.there === null ? t("productGone") : t("short", { name: p.name ?? "", there: figure.format(p.there), asked: figure.format(p.asked) })
    ),
  ].join(" ");
}
