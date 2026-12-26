import { useAtomValue } from "jotai";
import { Combobox, type ComboboxOption } from "@zuccadev-labs/zuix/zui";
import { BOOKS, type BookId, routeOf } from "./definitions";
import { anyOf, askerOf, idOf, type Page, peopleAtom, type Row, whereOf } from "./state";
import { useRecordName } from "./show";
import { bookTexts } from "./texts";

const FOUND = 20;

/** Chooses a record of another list, searched in Zenith as one types. */
export function RecordPicker({ to, value, label, onChange, invalid, only, placeholder }: {
  to: BookId;
  value: string | null;
  /** What the chosen one is called. */
  label: string;
  onChange: (id: string | null, row?: Row) => void;
  invalid?: boolean;
  /** A condition of those that can be chosen. */
  only?: Record<string, unknown>;
  placeholder?: string;
}) {
  const t = bookTexts.useText();
  const nameOf = useRecordName();
  const ask = useAtomValue(askerOf);
  const book = BOOKS[to];
  return (
    <Combobox
      value={value}
      selectedOptions={value ? [{ value, label: label || t("noName") }] : []}
      loadOptions={async (text, { signal }) => {
        const where = text.trim()
          ? book.search.length ? anyOf(book, text.trim()) : await whereOf(book, { q: text, filters: {} }, { ...ask!, signal })
          : {};
        const page = await ask!.zenith.call<Page>(routeOf(book), {
          query: { where: JSON.stringify(only ? { $and: [only, where] } : where), order: book.order, limit: FOUND },
          signal,
        });
        return page.results.map((row): RecordOption => ({ value: row.objectId, label: nameOf(book, row, page.names), row }));
      }}
      onValueChange={(id, option) => onChange(id, (option as RecordOption | null)?.row)}
      placeholder={placeholder ?? t("choose")}
      emptyText={t("noResults")}
      clearable
      invalid={invalid}
    />
  );
}
interface RecordOption extends ComboboxOption {
  row: Row;
}

/** Who manages it: the people of the team, and whoever has it now even if they no longer are. */
export function PersonPicker({ value, now, nowName, onChange }: {
  value: string | null;
  now: unknown;
  nowName: string;
  onChange: (id: string | null) => void;
}) {
  const t = bookTexts.useText();
  const people = useAtomValue(peopleAtom).data ?? [];
  const id = idOf(now);
  const options = people.map((p) => ({ value: p.objectId, label: p.username }));
  if (id && nowName && !options.some((o) => o.value === id)) options.unshift({ value: id, label: nowName });
  return (
    <Combobox value={value} options={options} onValueChange={onChange} placeholder={t("choose")} emptyText={t("noResults")} />
  );
}
