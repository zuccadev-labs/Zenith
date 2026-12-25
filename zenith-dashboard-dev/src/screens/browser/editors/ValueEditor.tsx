import { useState } from "react";
import { Button, Input, Select, Textarea } from "@zuccadev-labs/zuix/zui";
import type { Acl, Field, ParseDate, ParseFile, Pointer } from "@core/parse/types";
import { fromText, InvalidValue, toText } from "@core/parse/values";
import { type TextKey, texts } from "../../../i18n";
import { AclEditor } from "./AclEditor";
import { localInput } from "./dates";
import { FileEditor } from "./FileEditor";
import { PointerPicker } from "./PointerPicker";

/** What an editor holds: a value, `undefined` for none, and why it cannot be saved. */
export interface Draft {
  value: unknown;
  problem?: string;
}

/** Text of a value as its editor shows it. */
function asText(field: Field, value: unknown): string {
  if (value === undefined || value === null) return "";
  if (field.type === "Object" || field.type === "Array") return JSON.stringify(value, null, 2);
  if (field.type === "Polygon") return toText(value).replaceAll(") (", ")\n(");
  return toText(value);
}

const HINTS: Partial<Record<Field["type"], TextKey>> = {
  GeoPoint: "geoHint",
  Polygon: "polygonHint",
  Bytes: "bytesHint",
};

/** The editor of any Parse type. `onChange` receives a draft; the form decides when it is written. */
export function ValueEditor({ field, value, onChange, id, autoFocus, label }: {
  field: Field;
  value: unknown;
  onChange: (draft: Draft) => void;
  id?: string;
  autoFocus?: boolean;
  label: string;
}) {
  const t = texts.useText();
  const [text, setText] = useState(() => asText(field, value));
  const [problem, setProblem] = useState<string>();
  const type = (next: string) => {
    setText(next);
    try {
      const parsed = fromText(field.type, next, field.targetClass);
      setProblem(undefined);
      onChange({ value: parsed ?? undefined });
    } catch (e) {
      const why = t(`invalid_${e instanceof InvalidValue ? e.reason : "json"}` as TextKey);
      setProblem(why);
      onChange({ value: undefined, problem: why });
    }
  };
  const error = problem ? <p id={`${id}-problem`} className="picker__error" role="alert">{problem}</p> : null;
  const described = { "aria-invalid": problem ? true : undefined, "aria-describedby": problem ? `${id}-problem` : undefined };

  switch (field.type) {
    case "Boolean":
      return (
        <Select
          id={id}
          aria-label={label}
          value={value === undefined || value === null ? "none" : String(value)}
          options={[
            ...(field.required ? [] : [{ value: "none", label: t("noValue") }]),
            { value: "true", label: "true" },
            { value: "false", label: "false" },
          ]}
          onValueChange={(v) => onChange({ value: v === "none" ? undefined : v === "true" })}
        />
      );
    case "Number":
      return (
        <>
          <Input id={id} aria-label={label} autoFocus={autoFocus} inputMode="decimal" mono value={text} invalid={!!problem} {...described} onChange={(e) => type(e.target.value)} />
          {error}
        </>
      );
    case "Date":
      return (
        <Input
          id={id}
          aria-label={label}
          autoFocus={autoFocus}
          type="datetime-local"
          step={1}
          defaultValue={value ? localInput((value as ParseDate).iso) : ""}
          onChange={(e) =>
            onChange({
              value: e.target.value ? { __type: "Date", iso: new Date(e.target.value).toISOString() } : undefined,
            })}
        />
      );
    case "Pointer": {
      const target = field.targetClass ?? "";
      return (
        <PointerPicker
          id={id}
          label={label}
          className={target}
          value={(value as Pointer | undefined)?.objectId ?? null}
          onChange={(objectId) => onChange({ value: objectId ? { __type: "Pointer", className: target, objectId } : undefined })}
        />
      );
    }
    case "File":
      return (
        <FileEditor
          value={(value as ParseFile | undefined) ?? null}
          onChange={(file) => onChange({ value: file ?? undefined })}
          onBusy={(busy) => busy && onChange({ value, problem: t("uploading") })}
        />
      );
    case "ACL":
      return <AclEditor value={value as Acl | undefined} onChange={(acl) => onChange({ value: acl })} />;
    case "String":
      return (
        <Textarea id={id} aria-label={label} autoFocus={autoFocus} rows={1} autoRows maxRows={16} value={text} onChange={(e) => type(e.target.value)} />
      );
    default: {
      const json = field.type === "Object" || field.type === "Array";
      return (
        <>
          <Textarea
            id={id}
            aria-label={label}
            autoFocus={autoFocus}
            mono
            spellCheck={false}
            rows={json ? 3 : 1}
            autoRows
            maxRows={20}
            invalid={!!problem}
            placeholder={field.type === "Array" ? "[]" : field.type === "Object" ? "{}" : undefined}
            value={text}
            {...described}
            onChange={(e) => type(e.target.value)}
          />
          {error}
          {HINTS[field.type] ? <p className="muted">{t(HINTS[field.type]!)}</p> : null}
          {json && !problem && text.trim()
            ? (
              <Button size="xs" variant="ghost" onClick={() => type(JSON.stringify(JSON.parse(text), null, 2))}>
                {t("format")}
              </Button>
            )
            : null}
        </>
      );
    }
  }
}
