/** What a kind of content has: its fields, its languages and whether readers see it. */
import { atom, useAtomValue, useSetAtom } from "jotai";
import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  Combobox,
  ConfirmDialog,
  Field,
  Fieldset,
  IconButton,
  Input,
  NativeSelect,
  Switch,
  TagsInput,
  Textarea,
  useToast,
} from "@zuccadev-labs/zuix/zui";
import { ApiError } from "@core/api/client";
import { resourceAtom } from "@core/state/resource";
import { Ask } from "../books/Ask";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { ownerOf, pathAtom, zenithAtom } from "../state";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useLinks } from "../ui/links";
import { useTask } from "../ui/use-task";
import { type ContentType, ENTRIES, isConflict, nameOfType, TYPES, typesAtom } from "./model";
import { useLanguage } from "./show";
import { contentTexts } from "./texts";
import { type DraftField, draftOf, fieldsOf, isChoice, isLink, KINDS, problemOf, type TypeBody, typeName } from "./type-form";

const LANGUAGES = "ar bg bn ca cs da de el en es et eu fa fi fr gl he hi hr hu id it ja ko lt lv ms nl no pl pt ro ru sk sl sr sv sw th tr uk ur vi zh"
  .split(" ");
const NONE = "", BY_HAND = "hand";

const nameAtom = atom((get) => decodeURIComponent(get(pathAtom)?.split("/")[4] ?? ""));
/** Whether there are entries of it: then its shape is set. */
const usedAtom = resourceAtom<boolean>((get, signal) => {
  const name = get(nameAtom);
  if (name === "new") return Promise.resolve(false);
  return get(zenithAtom)?.call<{ count: number }>(ENTRIES, { query: { type: name, limit: 1, count: 1 }, signal }).then((r) => r.count > 0);
}, (get) => `${ownerOf(get)}\0${get(nameAtom)}`);

function FieldForm({ field, at, last, locked, languages, types, tried, all, onChange, onMove, onRemove }: {
  field: DraftField;
  at: number;
  last: boolean;
  locked: boolean;
  languages: number;
  types: ContentType[];
  tried: boolean;
  all: DraftField[];
  onChange: (change: Partial<DraftField>) => void;
  onMove: (by: number) => void;
  onRemove: () => void;
}) {
  const t = contentTexts.useText();
  const problem = tried ? problemOf(field, all) : null;
  const set = locked && !!field.was;
  const name = field.label.trim() || t("fieldN", { n: at + 1 });
  return (
    <Fieldset variant="card" legend={name} className="type-field">
      <div className="type-field__row">
        <Field label={t("fieldName")} required error={problem === "nameNeeded" || problem === "sameName" ? t(problem) : undefined}>
          <Input value={field.label} maxLength={100} autoComplete="off" onChange={(e) => onChange({ label: e.target.value })} />
        </Field>
        <Field label={t("fieldKind")}>
          <NativeSelect
            value={field.type}
            disabled={set}
            onChange={(e) => onChange({ type: e.target.value as DraftField["type"] })}
            options={(KINDS.includes(field.type) ? KINDS : [...KINDS, field.type])
              // What points to other entries needs some type to point to.
              .filter((k) => k === field.type || !isLink(k) || types.length)
              .map((k) => ({ value: k, label: t(`k_${k}`) }))}
          />
        </Field>
      </div>
      {isChoice(field.type)
        ? (
          <Field label={t("options")} required hint={t("onePerLine")} error={problem === "optionNeeded" ? t(problem) : undefined}>
            <TagsInput
              value={field.options}
              delimiters={[]}
              addOnBlur
              maxLength={100}
              max={200}
              removeLabel={(n) => t("removeNamed", { name: n })}
              onValueChange={(options) => onChange({ options })}
            />
          </Field>
        )
        : null}
      {isLink(field.type)
        ? (
          <Field label={t("pointsTo")} required error={problem === "targetNeeded" ? t(problem) : undefined}>
            <NativeSelect
              value={field.targetClass}
              disabled={set}
              onChange={(e) => onChange({ targetClass: e.target.value })}
              options={[{ value: "", label: t("choose") }, ...types.map((x) => ({ value: x.name, label: nameOfType(x) }))]}
            />
          </Field>
        )
        : null}
      <Field label={t("fieldHelp")}>
        <Input value={field.help} maxLength={500} autoComplete="off" onChange={(e) => onChange({ help: e.target.value })} />
      </Field>
      <div className="type-field__foot">
        <div className="checks">
          <Checkbox checked={field.required} onCheckedChange={(on) => onChange({ required: on === true })}>{t("isRequired")}</Checkbox>
          {languages > 1 || field.localized
            ? (
              <Checkbox checked={field.localized} disabled={set} onCheckedChange={(on) => onChange({ localized: on === true })}>
                {t("isLocalized")}
              </Checkbox>
            )
            : null}
          <Checkbox checked={field.private} onCheckedChange={(on) => onChange({ private: on === true })}>{t("isPrivate")}</Checkbox>
        </div>
        <div className="dash-row">
          <IconButton icon="arrow-up" variant="ghost" label={t("moveUp", { name })} disabled={at === 0} onClick={() => onMove(-1)} />
          <IconButton icon="arrow-down" variant="ghost" label={t("moveDown", { name })} disabled={last} onClick={() => onMove(1)} />
          <IconButton icon="trash" variant="ghost" label={t("removeField", { name })} onClick={onRemove} />
        </div>
      </div>
    </Fieldset>
  );
}

function TypeForm({ type, types, used }: { type?: ContentType; types: ContentType[]; used: boolean }) {
  const t = contentTexts.useText();
  const c = texts.useText();
  const links = useLinks();
  const { locale } = useFormat();
  const language = useLanguage();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const reload = useSetAtom(typesAtom);
  const nextKey = useRef(1000);
  const [label, setLabel] = useState(type ? nameOfType(type) : "");
  const [about, setAbout] = useState(type?.description ?? "");
  const [open, setOpen] = useState(type?.public ?? true);
  const [single, setSingle] = useState(type?.singleton ?? false);
  const [locales, setLocales] = useState(type?.locales ?? [locale as string]);
  const [main, setMain] = useState(type?.defaultLocale ?? (locale as string));
  const [fields, setFields] = useState<DraftField[]>(() =>
    type ? type.fields.map((f, i) => draftOf(i, f)) : [{ ...draftOf(0), label: t("firstField"), required: true }]
  );
  const [address, setAddress] = useState<string>(
    type
      ? !type.slug ? NONE : type.slugFrom ? String(type.fields.findIndex((f) => f.name === type.slugFrom)) : BY_HAND
      : "0",
  );
  const [tried, setTried] = useState(false);
  const [removing, setRemoving] = useState<DraftField | null>(null);
  const [deleting, setDeleting] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const [look, setLook] = useState(0);
  useEffect(() => {
    if (look) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [look]);

  const sources = fields.filter((f) => f.type === "String" && !f.private);
  // A field that can no longer give the address leaves it to be written by hand.
  const from = address === NONE || address === BY_HAND || sources.some((f) => String(f.key) === address) ? address : BY_HAND;
  const task = useTask(async () => {
    setTried(true);
    if (!label.trim() || !fields.length || fields.some((f) => problemOf(f, fields))) {
      setLook((n) => n + 1);
      return;
    }
    const slugKey = from === NONE || from === BY_HAND ? null : Number(from);
    const body: TypeBody = {
      ...(type ? { rev: type.rev } : { name: typeName(label, types.map((x) => x.name)) }),
      label: label.trim(),
      ...(about.trim() ? { description: about.trim() } : {}),
      ...fieldsOf(fields, locales.length, slugKey),
      locales,
      defaultLocale: main,
      public: open,
      singleton: single,
      slug: from !== NONE,
    };
    try {
      await zenith.call(type ? `${TYPES}/${encodeURIComponent(type.name)}` : TYPES, { method: type ? "PUT" : "POST", body });
    } catch (e) {
      throw isConflict(e) ? new Error(t("typeChanged")) : e;
    }
    toast({ title: t("typeSaved"), intent: "success" });
    reload();
    links.go("content-types");
  });
  const put = (key: number, change: Partial<DraftField>) => setFields((all) => all.map((f) => (f.key === key ? { ...f, ...change } : f)));
  const drop = (key: number) => setFields((all) => all.filter((f) => f.key !== key));
  const known = [...new Set([...LANGUAGES, ...locales])].map((l) => ({ value: l, label: language(l) }))
    .sort((a, b) => a.label.localeCompare(b.label, locale));

  return (
    <Screen
      title={type ? nameOfType(type) : t("newType")}
      above={<a className="z-link" {...links.to("content-types")}>{c("content-types")}</a>}
      actions={type && !used ? <Button icon="trash" onClick={() => setDeleting(true)}>{t("delete")}</Button> : null}
    >
      <form
        ref={form}
        className="stack type-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void task.start();
        }}
      >
        {used ? <Alert tone="info">{t("lockedHint")}</Alert> : null}
        <Field label={t("typeName")} hint={t("typeNameHint")} required error={tried && !label.trim() ? t("nameNeeded") : undefined}>
          <Input name="label" value={label} maxLength={100} autoComplete="off" onChange={(e) => setLabel(e.target.value)} />
        </Field>
        <Field label={t("typeDescription")}>
          <Textarea name="description" value={about} rows={2} maxLength={500} onChange={(e) => setAbout(e.target.value)} />
        </Field>
        <Switch checked={open} description={t("readersHint")} onCheckedChange={setOpen}>{t("readers")}</Switch>
        <Switch checked={single} disabled={used} description={t("singleHint")} onCheckedChange={setSingle}>{t("single")}</Switch>
        <Field label={t("languages")}>
          <Combobox
            multiple
            options={known}
            value={locales}
            emptyText={t("noResults")}
            removeLabel={(n) => t("removeNamed", { name: n })}
            onValueChange={(next) => {
              // The main one stays, and there is always one.
              const keep = next.includes(main) ? next : used || !next.length ? [main, ...next] : next;
              setLocales(keep);
              if (!keep.includes(main)) setMain(keep[0]!);
            }}
          />
        </Field>
        {locales.length > 1
          ? (
            <Field label={t("mainLanguage")} hint={t("mainLanguageHint")}>
              <NativeSelect
                value={main}
                disabled={used}
                onChange={(e) => setMain(e.target.value)}
                options={locales.map((l) => ({ value: l, label: language(l) }))}
              />
            </Field>
          )
          : null}
        <Field label={t("addressFrom")}>
          <NativeSelect
            value={from}
            onChange={(e) => setAddress(e.target.value)}
            options={[
              ...(used && type?.slug ? [] : [{ value: NONE, label: t("addressNone") }]),
              ...(used && !type?.slug ? [] : [
                { value: BY_HAND, label: t("addressByHand") },
                ...sources.map((f, i) => ({
                  value: String(f.key),
                  label: t("addressOf", { name: f.label.trim() || t("fieldN", { n: i + 1 }) }),
                })),
              ]),
            ]}
          />
        </Field>
        <h2 className="step">{t("fields")}</h2>
        {fields.map((f, i) => (
          <FieldForm
            key={f.key}
            field={f}
            at={i}
            last={i === fields.length - 1}
            locked={used}
            languages={locales.length}
            types={types}
            tried={tried}
            all={fields}
            onChange={(change) => put(f.key, change)}
            onMove={(by) =>
              setFields((all) => {
                const next = [...all];
                next.splice(i, 1);
                next.splice(i + by, 0, f);
                return next;
              })}
            onRemove={() => (used && f.was ? setRemoving(f) : drop(f.key))}
          />
        ))}
        {tried && !fields.length ? <p className="lines__error" role="alert">{t("oneField")}</p> : null}
        <div>
          <Button icon="plus" onClick={() => setFields((all) => [...all, draftOf(nextKey.current++)])}>{t("addField")}</Button>
        </div>
        {task.error ? <Alert tone="danger" role="alert">{task.error}</Alert> : null}
        <div className="dash-row">
          <Button type="submit" variant="primary" loading={task.busy}>{t("saveType")}</Button>
          <Button variant="ghost" disabled={task.busy} onClick={() => links.go("content-types")}>{t("goBack")}</Button>
        </div>
      </form>
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(on) => on || setRemoving(null)}
        title={t("removeFieldTitle", { name: removing?.label ?? "" })}
        description={t("removeFieldHint")}
        confirmLabel={t("remove")}
        cancelLabel={t("goBack")}
        intent="danger"
        onConfirm={() => {
          if (removing) drop(removing.key);
          setRemoving(null);
        }}
      />
      {deleting
        ? (
          <Ask
            title={t("deleteTitle", { name: nameOfType(type) })}
            hint={t("deleteTypeHint")}
            action={t("delete")}
            danger
            onClose={() => setDeleting(false)}
            run={async () => {
              try {
                await zenith.call(`${TYPES}/${encodeURIComponent(type!.name)}`, { method: "DELETE" });
              } catch (e) {
                throw e instanceof ApiError && e.code === 255 ? new Error(t("typeInUse")) : e;
              }
              toast({ title: t("deleted", { name: nameOfType(type) }), intent: "success" });
              reload();
              links.go("content-types");
            }}
          />
        )
        : null}
    </Screen>
  );
}

export default function TypePage() {
  const c = texts.useText();
  const name = useAtomValue(nameAtom);
  const types = useAtomValue(typesAtom);
  const reload = useSetAtom(typesAtom);
  const used = useAtomValue(usedAtom);
  const reloadUsed = useSetAtom(usedAtom);
  const type = types.data?.find((x) => x.name === name);
  if (types.data && used.data !== undefined && used.status !== "loading" && (type || name === "new")) {
    return <TypeForm key={`${name} ${type?.rev}`} type={type} types={types.data} used={used.data} />;
  }
  return (
    <Screen title={types.data && !type && name !== "new" ? c("pageNotFound") : c("content-types")}>
      {types.data
        ? type || name === "new" ? <Loaded of={used} reload={reloadUsed} rows={6}>{() => null}</Loaded> : null
        : <Loaded of={types} reload={reload} rows={6}>{() => null}</Loaded>}
    </Screen>
  );
}
