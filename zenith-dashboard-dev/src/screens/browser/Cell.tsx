import type { ReactNode } from "react";
import type { Zenith } from "@core/api/zenith";
import type { Acl, Field, ParseDate, ParseFile, ParseObject, Pointer } from "@core/parse/types";
import { aclRows } from "@core/parse/permissions";
import { fileLabel, toText, typeOf } from "@core/parse/values";
import { Icon } from "@zuccadev-labs/zuix/zicon/core";
import type { TextKey, texts } from "../../i18n";
import { AppLink } from "../../ui/AppLink";
import { classPath } from "../../ui/navigation";

export interface CellContext {
  t: ReturnType<typeof texts.translate>;
  slug: string;
  className: string;
  zenith: Zenith;
  /** What stands for the objects of a class where something points to them, by `class id`. */
  labels?: ReadonlyMap<string, string>;
  dates: Intl.DateTimeFormat;
  /** Whether files open: a read-only account sees their names. */
  files: boolean;
  /** Opens the editor of a value; null when the operator cannot write. */
  edit: ((row: ParseObject, field: string) => void) | null;
}

const MAX = 200;
const clip = (text: string) => (text.length > MAX ? `${text.slice(0, MAX)}…` : text);

/** Types edited in the cell itself, with text. The rest open an editor of their own. */
export const isInline = (field: Field, value: unknown): boolean =>
  field.type === "Number" || field.type === "Boolean" ||
  (field.type === "String" && (typeof value !== "string" || (value.length <= MAX && !value.includes("\n"))));

function aclText(acl: Acl | undefined, t: CellContext["t"]): string {
  const rows = aclRows(acl);
  if (!acl) return t("aclPublic");
  if (!rows.length) return t("aclMaster");
  return rows.map((r) =>
    `${r.who === "*" ? t("everyone") : r.who}: ${
      [r.read && t("read"), r.write && t("write")].filter(Boolean).join(", ")
    }`
  ).join("; ");
}

/** One value of a row, as its type is best read. */
export function cell(name: string, field: Field, row: ParseObject, ctx: CellContext): ReactNode {
  const { t, edit } = ctx;
  const value = row[name];
  const opener = (content: ReactNode, title?: string) =>
    edit && name !== "createdAt" && name !== "updatedAt"
      ? (
        <button type="button" className="cell" title={title} onClick={() => edit(row, name)}>
          {content}
        </button>
      )
      : <span title={title}>{content}</span>;

  if (field.type === "Relation") {
    return (
      <AppLink
        className="cell-link"
        to={classPath(ctx.slug, field.targetClass ?? "", {
          relation: { className: ctx.className, objectId: row.objectId, key: name },
        })}
      >
        {t("viewRelation")}
      </AppLink>
    );
  }
  if (field.type === "ACL") return opener(aclText(row.ACL, t));
  const kind = typeOf(value);
  if (kind === null) {
    const nothing = <span className="cell-none">{value === null ? "null" : t("noValue")}</span>;
    return isInline(field, value) ? nothing : opener(nothing);
  }
  switch (field.type) {
    case "Date": {
      const iso = typeof value === "string" ? value : (value as ParseDate).iso;
      const at = new Date(iso);
      return opener(Number.isNaN(at.getTime()) ? iso : <time dateTime={iso}>{ctx.dates.format(at)}</time>, iso);
    }
    case "Pointer": {
      const { className, objectId } = value as Pointer;
      return (
        <AppLink
          className="cell-link"
          title={`${className} ${objectId}`}
          to={classPath(ctx.slug, className ?? field.targetClass ?? "", {
            filters: [{ field: "objectId", constraint: "eq", compareTo: objectId }],
          })}
        >
          {ctx.labels?.get(`${className} ${objectId}`) || objectId}
        </AppLink>
      );
    }
    case "File": {
      const { name: file } = value as ParseFile;
      if (!ctx.files) return fileLabel(file);
      return (
        <a className="cell-link" href={ctx.zenith.fileUrl(file)} target="_blank" rel="noreferrer">
          <Icon name="paper-clip" size={14} />
          {fileLabel(file)}
        </a>
      );
    }
    case "Boolean":
      return <span className="cell-bool" data-value={String(value)}>{String(value)}</span>;
    case "Number":
      return String(value);
    case "String":
      return isInline(field, value) ? String(value) : opener(clip(String(value)));
    default:
      return opener(clip(toText(value)));
  }
}

export const typeLabel = (field: Field, t: CellContext["t"]): string =>
  field.targetClass ? `${t(`type_${field.type}` as TextKey)}: ${field.targetClass}` : t(`type_${field.type}` as TextKey);
