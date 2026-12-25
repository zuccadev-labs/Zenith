import { useAtomValue } from "jotai";
import { Combobox } from "@zuccadev-labs/zuix/zui";
import type { ParseObject } from "@core/parse/types";
import { texts } from "../../../i18n";
import { schemasAtom, zenithAtom } from "../../../state";
import { labelField } from "./label-field";

const PAGE = 20;
const escape = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** Chooses an object of a class by its name or its id. */
export function PointerPicker({ className, value, onChange, label, id, by = "objectId" }: {
  className: string;
  value: string | null;
  onChange: (value: string | null) => void;
  label?: string;
  id?: string;
  /** What the choice gives: the object's id or another of its fields, as a role's name in an ACL. */
  by?: string;
}) {
  const t = texts.useText();
  const zenith = useAtomValue(zenithAtom)!;
  const field = labelField(useAtomValue(schemasAtom).data?.schemas.find((s) => s.className === className));
  const option = (row: ParseObject) => {
    const name = field && typeof row[field] === "string" ? String(row[field]) : "";
    const key = String(row[by] ?? row.objectId);
    return { value: key, label: name && name !== key ? `${name} (${row.objectId})` : key };
  };
  return (
    <Combobox
      id={id}
      aria-label={label}
      value={value}
      selectedOptions={value ? [{ value, label: value }] : []}
      onValueChange={(v: string | null) => onChange(v?.trim() || null)}
      allowCustomValue
      clearable
      placeholder={t("searchClass", { name: className })}
      filter={false}
      options={[]}
      loadOptions={async (query, { signal, page }) => {
        const text = query.trim();
        const start = { $regex: `^${escape(text.slice(0, 80))}`, $options: "i" };
        const where = !text || text === value
          ? {}
          : { $or: [{ objectId: text }, ...(field ? [{ [field]: start }] : [])] };
        const { results } = await zenith.find(className, {
          where,
          order: "-createdAt",
          limit: PAGE,
          skip: ((page ?? 1) - 1) * PAGE,
          keys: field ? [field, by] : undefined,
        }, signal);
        return { options: results.map(option), hasMore: results.length === PAGE };
      }}
    />
  );
}
