import { useAtomValue, useStore } from "jotai";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Badge, Button, Checkbox, Field, IconButton, Input, Select, useToast } from "@zuccadev-labs/zuix/zui";
import {
  BASE_FIELDS,
  CLASS_NAME,
  type Field as ParseField,
  FIELD_NAME,
  FIELD_TYPES,
  type FieldType,
} from "@core/parse/types";
import { useAction } from "@core/ui/use-action";
import { type TextKey, texts } from "../../../i18n";
import {
  classNamesAtom,
  countsAtom,
  countAtom,
  dialogAtom,
  reloadRowsAtom,
  schemaAtom,
  schemasAtom,
  selectionAtom,
  viewAtom,
  whereAtom,
  zenithAtom,
} from "../../../state";
import { classPath, useSlug } from "../../../ui/navigation";
import { typeLabel } from "../Cell";
import { type Draft, ValueEditor } from "../editors/ValueEditor";
import { FormModal } from "./FormModal";

export function NewClassDialog() {
  const t = texts.useText();
  const store = useStore();
  const navigate = useNavigate();
  const slug = useSlug();
  const zenith = useAtomValue(zenithAtom)!;
  const names = useAtomValue(classNamesAtom);
  const [name, setName] = useState("");
  const clean = name.trim();
  const problem = !clean
    ? undefined
    : !CLASS_NAME.test(clean)
    ? t("classNameRules")
    : names.includes(clean)
    ? t("alreadyThere")
    : undefined;
  const create = useAction(async () => {
    await zenith.createClass(clean);
    store.set(schemasAtom);
    store.set(dialogAtom, null);
    navigate(classPath(slug, clean));
  });
  return (
    <FormModal
      size="sm"
      title={t("newClass")}
      action={t("createClass")}
      busy={create.busy}
      error={create.error}
      disabled={!clean || !!problem}
      onSubmit={() => void create.start()}
    >
      <Field label={t("name")} hint={t("classNameHint")} error={problem}>
        <Input autoFocus mono spellCheck={false} autoCapitalize="none" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
    </FormModal>
  );
}

/** Types whose default value makes sense to write once for every object. */
const DEFAULTS: ReadonlySet<FieldType> = new Set(["String", "Number", "Boolean", "Date", "Object", "Array", "GeoPoint"]);

export function FieldsDialog() {
  const t = texts.useText();
  const { toast } = useToast();
  const store = useStore();
  const zenith = useAtomValue(zenithAtom)!;
  const { className, fields } = useAtomValue(schemaAtom)!;
  const classes = useAtomValue(classNamesAtom);
  const [name, setName] = useState("");
  const [type, setType] = useState<FieldType>("String");
  const [target, setTarget] = useState("");
  const [required, setRequired] = useState(false);
  const [initial, setInitial] = useState<Draft>({ value: undefined });
  const [removing, setRemoving] = useState<string>();
  const clean = name.trim();
  const points = type === "Pointer" || type === "Relation";
  const problem = !clean ? undefined : !FIELD_NAME.test(clean) ? t("fieldNameRules") : fields[clean] ? t("alreadyThere") : undefined;
  const add = useAction(async () => {
    const field: ParseField = {
      type,
      ...(points ? { targetClass: target } : {}),
      ...(required && type !== "Relation" ? { required: true } : {}),
      ...(initial.value === undefined || !DEFAULTS.has(type) ? {} : { defaultValue: initial.value }),
    };
    await zenith.editFields(className, { [clean]: field });
    store.set(schemasAtom);
    toast({ title: t("fieldAdded", { name: clean }), intent: "success" });
    setName("");
    setRequired(false);
    setInitial({ value: undefined });
  });
  const change = useAction(async (field: string, next: ParseField | { __op: "Delete" }) => {
    await zenith.editFields(className, { [field]: next });
    store.set(schemasAtom);
    store.set(reloadRowsAtom);
    setRemoving(undefined);
  });
  const own = Object.keys(fields).filter((n) => !BASE_FIELDS.has(n));
  return (
    <FormModal
      size="lg"
      title={t("fieldsOf", { name: className })}
      action={t("addField")}
      busy={add.busy}
      error={add.error ?? change.error}
      disabled={!clean || !!problem || (points && !target) || !!initial.problem}
      onSubmit={() => void add.start()}
    >
      {own.length
        ? (
          <ul className="fields">
            {own.map((n) => {
              const field = fields[n]!;
              return (
                <li key={n}>
                  <span className="fields__name" translate="no">{n}</span>
                  <span className="object__type">{typeLabel(field, t)}</span>
                  {field.defaultValue === undefined
                    ? null
                    : <Badge size="sm">{t("defaultIs", { value: JSON.stringify(field.defaultValue).slice(0, 40) })}</Badge>}
                  <span className="grow" />
                  {removing === n
                    ? (
                      <span className="dash-row" role="group" aria-label={t("deleteFieldTitle", { name: n })}>
                        <span className="fields__ask">{t("deleteFieldHint")}</span>
                        <Button size="sm" variant="danger" loading={change.busy} onClick={() => void change.start(n, { __op: "Delete" })}>
                          {t("deleteField")}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setRemoving(undefined)}>{t("cancel")}</Button>
                      </span>
                    )
                    : (
                      <>
                        {field.type === "Relation"
                          ? null
                          : (
                            <Checkbox
                              checked={!!field.required}
                              disabled={change.busy}
                              aria-label={t("fieldIsRequired", { name: n })}
                              onCheckedChange={(on) => void change.start(n, { ...field, required: on === true })}
                            >
                              {t("required")}
                            </Checkbox>
                          )}
                        <IconButton size="sm" icon="trash" label={t("deleteFieldTitle", { name: n })} onClick={() => setRemoving(n)} />
                      </>
                    )}
                </li>
              );
            })}
          </ul>
        )
        : <p className="muted">{t("noFields")}</p>}
      <fieldset className="fields__new">
        <legend>{t("newField")}</legend>
        <Field label={t("name")} error={problem}>
          <Input mono spellCheck={false} autoCapitalize="none" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t("type")}>
          <Select
            value={type}
            options={FIELD_TYPES.map((x) => ({ value: x, label: t(`type_${x}` as TextKey) }))}
            onValueChange={(x) => {
              setType(x as FieldType);
              setInitial({ value: undefined });
            }}
          />
        </Field>
        {points
          ? (
            <Field label={t("targetClass")}>
              <Select
                searchable
                placeholder={t("choose")}
                value={target}
                options={[...new Set(["_User", "_Role", ...classes])].map((x) => ({ value: x, label: x }))}
                onValueChange={setTarget}
              />
            </Field>
          )
          : null}
        {type === "Relation" ? null : (
          <Checkbox checked={required} onCheckedChange={(on) => setRequired(on === true)}>{t("required")}</Checkbox>
        )}
        {DEFAULTS.has(type)
          ? (
            <div className="object__field" key={type}>
              <label htmlFor="default-value">{t("defaultValue")}</label>
              <ValueEditor id="default-value" label={t("defaultValue")} field={{ type }} value={initial.value} onChange={setInitial} />
            </div>
          )
          : null}
      </fieldset>
    </FormModal>
  );
}

/** Deletes every row of a class, or the ones of the filter on screen. */
export function PurgeDialog() {
  const t = texts.useText();
  const { toast } = useToast();
  const store = useStore();
  const zenith = useAtomValue(zenithAtom)!;
  const { className } = useAtomValue(schemaAtom)!;
  const { filters, relation } = useAtomValue(viewAtom);
  const [typed, setTyped] = useState("");
  const purge = useAction(async () => {
    await zenith.purge(className);
    toast({ title: t("purged", { name: className }), intent: "success" });
    store.set(selectionAtom, []);
    store.set(reloadRowsAtom);
    store.set(countsAtom);
    store.set(dialogAtom, null);
  });
  return (
    <FormModal
      size="sm"
      danger
      title={t("purgeTitle", { name: className })}
      description={t(filters.length || relation ? "purgeIgnoresFilter" : "cannotUndo")}
      action={t("deleteAllRows")}
      busy={purge.busy}
      error={purge.error}
      disabled={typed !== className}
      onSubmit={() => void purge.start()}
    >
      <Field label={t("typeName", { name: className })}>
        <Input autoFocus mono autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
      </Field>
    </FormModal>
  );
}

export function DeleteClassDialog() {
  const t = texts.useText();
  const store = useStore();
  const navigate = useNavigate();
  const slug = useSlug();
  const zenith = useAtomValue(zenithAtom)!;
  const { className } = useAtomValue(schemaAtom)!;
  const where = useAtomValue(whereAtom);
  const count = useAtomValue(countAtom).data;
  const [typed, setTyped] = useState("");
  const unfiltered = Object.keys(where).length === 0;
  const remove = useAction(async () => {
    // Zenith only drops an empty class.
    await zenith.purge(className);
    await zenith.deleteClass(className);
    store.set(dialogAtom, null);
    navigate(`/apps/${encodeURIComponent(slug)}/browser`);
    store.set(schemasAtom);
  });
  return (
    <FormModal
      size="sm"
      danger
      title={t("deleteClassTitle", { name: className })}
      description={unfiltered && count ? t("deleteClassRows", { count }) : t("deleteClassHint")}
      action={t("deleteClass")}
      busy={remove.busy}
      error={remove.error}
      disabled={typed !== className}
      onSubmit={() => void remove.start()}
    >
      <Field label={t("typeName", { name: className })}>
        <Input autoFocus mono autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
      </Field>
    </FormModal>
  );
}

