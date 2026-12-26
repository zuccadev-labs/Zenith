/** Creates a record or changes it, in a panel over the list. */
import { useAtomValue, useSetAtom } from "jotai";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Alert, Button, ConfirmDialog, DateInput, Drawer, Field, Input, NativeSelect, Textarea, useToast } from "@zuccadev-labs/zuix/zui";
import { texts } from "../i18n";
import { permissionsAtom, sessionAtom, zenithAtom } from "../state";
import { Figure } from "../ui/Figure";
import { useTask } from "../ui/use-task";
import { asksFor, type Book, BOOKS, type Field as FieldDef, routeOf } from "./definitions";
import { LinesField } from "./Lines";
import { PersonPicker, RecordPicker } from "./Picker";
import { IN_USE, mayManage, mayRead, nameOf, type Names, type Row } from "./state";
import { useRecordName } from "./show";
import { mainAtom, mainFor } from "./warehouses";
import { bookTexts, fieldLabel, valueLabel } from "./texts";
import { bodyOf, type Form, type FormLine, formOf, problemsOf } from "./values";

const CURRENCIES = "EUR USD GBP CHF MXN COP ARS CLP PEN BRL".split(" ");

export function RecordForm({ book, row, start, names, onClose, onDone }: {
  book: Book;
  /** The record to change; without it, a new one. */
  row?: Row;
  /** What a new one already has. */
  start?: Partial<Row>;
  names?: Names;
  onClose: () => void;
  onDone: (row: Row) => void;
}) {
  const t = bookTexts.useText();
  const c = texts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const session = useAtomValue(sessionAtom)!;
  const permissions = useAtomValue(permissionsAtom);
  const recordName = useRecordName();
  // Without warehouses there is nothing to choose; if it cannot be known, it is asked.
  const main = useAtomValue(mainFor(book));
  const several = !!main.data || main.status === "error";
  const reloadMain = useSetAtom(mainAtom);
  const id = useId();
  const element = useRef<HTMLFormElement>(null);
  const creating = !row;
  const [before] = useState<Form>(() => {
    const form = formOf(book, row ?? start);
    if (creating && "owner" in form) form.owner ??= session.userId;
    if (creating && "currency" in form) form.currency ||= "EUR";
    return form;
  });
  const [form, setForm] = useState(before);
  // The name of what is linked while it is on the form.
  const [labels, setLabels] = useState<Record<string, string>>(() =>
    Object.fromEntries(book.fields.filter((x) => x.kind === "link").map((x) => [x.name, nameOf((row ?? start)?.[x.name], names ?? row?.names)]))
  );
  const [problems, setProblems] = useState<Record<string, string>>({});
  const set = (name: string, value: Form[string]) => {
    setForm((now) => ({ ...now, [name]: value }));
    if (problems[name]) setProblems(({ [name]: _gone, ...rest }) => rest);
  };
  const [leaving, setLeaving] = useState(false);
  const save = useTask(async () => {
    const body = bodyOf(book, form, creating ? undefined : before);
    if (!creating && !Object.keys(body).length) return onClose();
    const saved = await zenith.call<Row>(routeOf(book, row?.objectId), { method: creating ? "POST" : "PUT", body });
    const name = recordName(book, saved, names ?? { Contact: { [String(form.contact)]: labels.contact ?? "" } });
    toast({ title: creating ? t("created", { name }) : t("saved"), intent: "success" });
    // The first one brings the main one, and this may be the main one with another name.
    if (book.id === "warehouses") reloadMain();
    onDone(saved);
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found = problemsOf(book, form, creating, t);
    // Drawn before the focus moves: a hidden message cannot be described by its field.
    flushSync(() => setProblems(found));
    const first = book.fields.find((x) => found[x.name]);
    if (!first) return void save.start();
    element.current?.querySelector<HTMLElement>(
      `[data-field="${first.name}"] :is(input:not([type="hidden"]), select, textarea, button)`,
    )?.focus();
  };

  const control = (x: FieldDef): ReactNode => {
    const value = form[x.name];
    const text = String(value ?? "");
    const change = (e: { target: { value: string } }) => set(x.name, e.target.value);
    const mark = { invalid: !!problems[x.name] };
    switch (x.kind) {
      case "long":
        return <Textarea name={x.name} rows={4} maxLength={x.max} value={text} onChange={change} />;
      case "money":
      case "number":
        return (
          <Figure
            kind={x.kind === "money" ? "money" : x.name === "size" ? "whole" : "units"}
            name={x.name}
            value={value as number | null}
            onChange={(n) => set(x.name, n)}
            {...mark}
          />
        );
      case "day":
      case "moment":
        return <DateInput name={x.name} type={x.kind === "day" ? "date" : "datetime-local"} value={text} onChange={change} {...mark} />;
      case "choice":
      case "currency": {
        const options = x.kind === "currency" ? CURRENCIES : x.choices!;
        const all = text && !options.includes(text) ? [text, ...options] : options;
        return (
          <NativeSelect
            name={x.name}
            block
            value={text}
            onChange={change}
            placeholder={text ? undefined : t("choose")}
            options={all.map((o) => ({ value: o, label: x.kind === "currency" ? o : valueLabel(t, o) }))}
            {...mark}
          />
        );
      }
      case "link":
        return (
          <RecordPicker
            to={x.to!}
            value={value as string | null}
            label={labels[x.name] ?? ""}
            only={x.to === "warehouses" ? IN_USE : undefined}
            onChange={(linked, chosen) => {
              set(x.name, linked);
              setLabels((now) => ({ ...now, [x.name]: chosen ? recordName(BOOKS[x.to!], chosen) : "" }));
            }}
            {...mark}
          />
        );
      case "owner":
        return (
          <PersonPicker
            value={value as string | null}
            now={row?.owner ?? { objectId: session.userId }}
            nowName={row ? nameOf(row.owner, names ?? row.names) : session.username}
            onChange={(who) => set(x.name, who)}
          />
        );
      default:
        return (
          <Input
            name={x.name}
            type={x.kind === "tags" || x.kind === "text" ? "text" : x.kind}
            maxLength={x.max}
            value={text}
            onChange={change}
            autoComplete="off"
            {...(x.kind === "email" || x.kind === "url" ? { autoCapitalize: "none", spellCheck: false } : {})}
            {...mark}
          />
        );
    }
  };

  const shown = book.fields.filter((x) =>
    asksFor(book, x, creating) && (!x.when || form[x.when[0]] === x.when[1]) &&
    (x.to !== "warehouses" || several) && (x.kind !== "link" || mayRead(permissions, BOOKS[x.to!])) && (x.kind !== "owner" || mayManage(permissions, book))
  );
  // Escape, or a click beside the panel, must not throw away what was written.
  const leave = () => form === before ? onClose() : setLeaving(true);
  const wide = shown.some((x) => x.kind === "items" || x.kind === "lines");
  return (
    <Drawer
      open
      onOpenChange={(open) => open || save.busy || leave()}
      size={wide ? "lg" : "md"}
      title={creating ? t(`new_${book.id}`) : t("editNamed", { name: recordName(book, row, names) })}
      footer={
        <div className="dash-row">
          <Button type="submit" form={id} variant="primary" loading={save.busy}>{t(creating ? "create" : "save")}</Button>
          <Button variant="ghost" disabled={save.busy} onClick={leave}>{c("cancel")}</Button>
        </div>
      }
    >
      <form id={id} ref={element} className="dash-form" onSubmit={submit} noValidate>
        {save.error ? <Alert tone="danger" role="alert">{save.error}</Alert> : null}
        {shown.map((x) =>
          x.kind === "items" || x.kind === "lines"
            ? (
              <div key={x.name} data-field={x.name}>
                <LinesField
                  kind={x.kind}
                  label={fieldLabel(t, book.id, x.name)}
                  rows={form[x.name] as FormLine[]}
                  purchase={form.type === "purchase" || row?.type === "purchase"}
                  currency={String(form.currency ?? "")}
                  error={problems[x.name]}
                  onChange={(rows) => set(x.name, rows)}
                />
              </div>
            )
            : (
              <Field
                key={x.name}
                data-field={x.name}
                label={fieldLabel(t, book.id, x.name)}
                required={x.required}
                hint={x.kind === "tags" ? t("tagsHint") : x.kind === "owner" ? t("whoSees") : x.name === "warehouse" ? t("warehouseHint") : undefined}
                error={problems[x.name]}
              >
                {control(x)}
              </Field>
            )
        )}
      </form>
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        intent="danger"
        title={t("discardTitle")}
        description={t("discardHint")}
        confirmLabel={t("discard")}
        cancelLabel={t("keepEditing")}
        onConfirm={onClose}
      />
    </Drawer>
  );
}
