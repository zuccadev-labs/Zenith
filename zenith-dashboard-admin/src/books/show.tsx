/** A value on the screen: a word, a sum, a day or the way to another record. */
import { useAtomValue } from "jotai";
import { type ReactNode, useMemo } from "react";
import { Badge, Chip } from "@zuccadev-labs/zuix/zui";
import { dateOf, useFormat, type When } from "../format";
import { permissionsAtom } from "../state";
import { useLinks } from "../ui/links";
import { type Book, BOOKS, type Field } from "./definitions";
import { idOf, mayRead, nameOf, type Names, type Row } from "./state";
import { bookTexts, valueLabel } from "./texts";

type Tone = "neutral" | "accent" | "success" | "warning" | "danger" | "info";
const TONES: Record<string, Tone> = {
  won: "success",
  lost: "danger",
  approved: "info",
  fulfilling: "warning",
  fulfilled: "success",
  cancelled: "neutral",
  sent: "info",
  overdue: "danger",
  paid: "success",
  negotiation: "warning",
  proposal: "info",
  active: "success",
};
export function Value({ of }: { of: unknown }) {
  const t = bookTexts.useText();
  return of ? <Badge tone={TONES[String(of)] ?? "neutral"}>{valueLabel(t, of)}</Badge> : null;
}

/** Sums with their own currency; without one, only the number. */
export function useMoney() {
  const { locale } = useFormat();
  return useMemo(() => {
    const plain = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (n: unknown, currency?: unknown): string => {
      if (typeof n !== "number") return "";
      try {
        return currency ? new Intl.NumberFormat(locale, { style: "currency", currency: String(currency) }).format(n) : plain.format(n);
      } catch {
        // A currency somebody wrote by hand.
        return `${plain.format(n)} ${currency}`;
      }
    };
  }, [locale]);
}

export function useMoment() {
  const { locale } = useFormat();
  return useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
    return (when: unknown): string => {
      const d = dateOf(when as When);
      return d ? format.format(d) : "";
    };
  }, [locale]);
}

/** The way to a record this person may open, or only its name. */
export function RecordLink({ book, id, children }: { book: Book; id: string; children: ReactNode }) {
  const links = useLinks();
  const open = mayRead(useAtomValue(permissionsAtom), book);
  return open ? <a className="z-link" {...links.to(`${book.id}/${encodeURIComponent(id)}`)}>{children}</a> : <>{children}</>;
}

export function FieldValue({ field, row, names, plain }: {
  field: Field;
  row: Row;
  names?: Names;
  /** In a list, where a link on every cell would hide the one that opens the row. */
  plain?: boolean;
}): ReactNode {
  const f = useFormat();
  const money = useMoney();
  const moment = useMoment();
  const t = bookTexts.useText();
  const value = row[field.name];
  if (value === null || value === undefined || value === "") return null;
  if (plain && ["email", "tel", "url"].includes(field.kind)) return String(value);
  switch (field.kind) {
    case "money":
      return <span className="figure">{money(value, row.currency)}</span>;
    case "number":
      return (
        <span className="figure">
          {f.number(Number(value))}
          {field.name === "stockQty" && isLow(row) ? <> <Badge tone="warning">{t("lowStock")}</Badge></> : null}
        </span>
      );
    case "day":
      return <span className="figure">{f.day(value as When)}</span>;
    case "moment":
      return <span className="figure">{moment(value)}</span>;
    case "choice":
      return <Value of={value} />;
    case "tags":
      return Array.isArray(value) && value.length
        ? <span className="dash-row">{value.map((x) => <Chip key={String(x)}>{String(x)}</Chip>)}</span>
        : null;
    case "link": {
      const id = idOf(value);
      const name = nameOf(value, names);
      return id && name ? plain ? name : <RecordLink book={BOOKS[field.to!]} id={id}>{name}</RecordLink> : null;
    }
    case "owner":
      return nameOf(value, names) || null;
    case "email":
      return <a className="z-link" href={`mailto:${encodeURI(String(value))}`}>{String(value)}</a>;
    case "tel":
      return <a className="z-link" href={`tel:${String(value).replace(/[^\d+]/g, "")}`}>{String(value)}</a>;
    case "url":
      return /^https?:\/\//.test(String(value))
        ? <a className="z-link" href={String(value)} target="_blank" rel="noreferrer">{String(value).replace(/^https?:\/\//, "")}</a>
        : String(value);
    case "long":
      return <span className="prose">{String(value)}</span>;
    default:
      return String(value);
  }
}

export const isLow = (row: Row): boolean =>
  typeof row.minStockQty === "number" && row.minStockQty > 0 && Number(row.stockQty ?? 0) <= row.minStockQty;

/** What a record is called on the screen. */
export function useRecordName() {
  const t = bookTexts.useText();
  return useMemo(() => (book: Book, row: Row, names: Names | undefined = row.names): string => {
    if (book.id === "leads") return nameOf(row.contact, names) || t("noName");
    // Zenith writes this one in the language of the server.
    if (book.id === "activities" && row.type === "system" && row.contact) return t("contactCreated");
    if (book.id === "invoices" && !row.number) return t("noNumber");
    return String(row[book.title] ?? "") || t("noName");
  }, [t]);
}

/** What a task or a notice says, that opens the record it is about for whoever may read it. */
export function AboutLink({ of, children }: { of: { targetClassName?: string; targetId?: string }; children: ReactNode }) {
  const book = Object.values(BOOKS).find((b) => b.className === of.targetClassName);
  return book && of.targetId ? <RecordLink book={book} id={of.targetId}>{children}</RecordLink> : <>{children}</>;
}
