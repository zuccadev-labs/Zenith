import { useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { Alert, Button, Checkbox, Field, IconButton, Input, Modal, Select, Textarea } from "@zuccadev-labs/zuix/zui";
import { useAction } from "@core/ui/use-action";
import { classNamesAtom, type CustomField, type CustomObject, customObjectsAtom, customTypesAtom, readValue, type SegmentRule, segmentsAtom, type UserSegment, writeValue } from "../../state";
import { tools } from "../../i18n/tools";
import { zen, type ZenKey } from "../../i18n/zenith";
import { FormModal } from "../browser/dialogs/FormModal";
import { useCall, useOpen } from "./parts";

const ROLE = "$role";
const OPS = ["==", "!=", ">", "<", "contains", "has"];

interface RuleDraft {
  id: number;
  field: string;
  op: string;
  value: string;
}
let nextId = 0;
const draftOf = (r?: SegmentRule): RuleDraft => ({
  id: nextId++,
  field: !r || r.field === ROLE ? "" : r.field,
  op: r?.op ?? "==",
  value: r ? (r.op === "has" ? String(r.value) : writeValue(r.value)) : "",
});

export function SegmentForm({ segment }: { segment?: UserSegment }) {
  const z = zen.useText();
  const t = tools.useText();
  const open = useOpen();
  const call = useCall();
  const taken = (useAtomValue(segmentsAtom).data ?? []).map((s) => s.name);
  const [name, setName] = useState("");
  const [description, setDescription] = useState(segment?.description ?? "");
  const [rules, setRules] = useState<RuleDraft[]>(() => segment?.rules.length ? segment.rules.map(draftOf) : [draftOf()]);
  const change = (id: number, next: Partial<RuleDraft>) => setRules((all) => all.map((r) => (r.id === id ? { ...r, ...next } : r)));
  // Zenith replaces the one with that name without asking.
  const repeated = !segment && taken.includes(name.trim());
  const save = useAction(async () => {
    await call("/segments", "POST", {
      name: segment?.name ?? name.trim(),
      description: description.trim(),
      rules: rules.map((r) => r.op === "has" ? { field: ROLE, op: r.op, value: r.value.trim() } : { field: r.field.trim(), op: r.op, value: readValue(r.value) }),
      ...(segment?.refreshInterval ? { refreshInterval: segment.refreshInterval } : {}),
    }, [segmentsAtom]);
    open(null);
  });
  return (
    <FormModal
      size="lg"
      title={segment ? z("editFlag", { name: segment.name }) : z("newSegment")}
      description={z("segmentAll")}
      action={segment ? t("save") : z("newSegment")}
      busy={save.busy}
      error={save.error}
      disabled={(!segment && (!/^[\w.:-]{1,128}$/.test(name.trim()) || repeated)) || !rules.length || rules.some((r) => r.op === "has" ? !r.value.trim() : !r.field.trim())}
      onSubmit={() => void save.start()}
    >
      {segment ? null : (
        <Field label={t("name")} hint={z("flagNameHint")} error={repeated ? t("nameTaken") : undefined}>
          <Input autoFocus mono spellCheck={false} maxLength={128} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
      )}
      <Field label={z("description")} hint={t("optional")}><Input value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
      <fieldset className="rules">
        <legend>{z("segmentRules")}</legend>
        <p className="muted">{z("ruleValueHint")}</p>
        {rules.map((r, i) => (
          <div key={r.id} className="filters__row">
            {r.op === "has" ? null : <Input mono spellCheck={false} maxLength={128} aria-label={z("ruleField", { n: i + 1 })} placeholder={z("field")} value={r.field} onChange={(e) => change(r.id, { field: e.target.value })} />}
            <Select aria-label={z("ruleOp", { n: i + 1 })} value={r.op} onValueChange={(op) => change(r.id, { op })} options={OPS.map((op) => ({ value: op, label: z(`ruleOp_${op}` as ZenKey) }))} />
            <Input spellCheck={false} aria-label={z("ruleValue", { n: i + 1 })} placeholder={t("value")} value={r.value} onChange={(e) => change(r.id, { value: e.target.value })} />
            <IconButton icon="trash" label={z("ruleRemove", { n: i + 1 })} disabled={rules.length === 1} onClick={() => setRules((all) => all.filter((x) => x.id !== r.id))} />
          </div>
        ))}
        <Button icon="plus" disabled={rules.length >= 50} onClick={() => setRules((all) => [...all, draftOf()])}>{z("ruleAdd")}</Button>
      </fieldset>
    </FormModal>
  );
}

/** Shown at once; the whole list is a button away. */
const SHOWN = 100;

export function SegmentPeople({ segment }: { segment: UserSegment }) {
  const z = zen.useText();
  const open = useOpen();
  const call = useCall();
  const [ids, setIds] = useState<string[]>();
  const [all, setAll] = useState(false);
  const read = useAction(async () => setIds((await call<{ userIds: string[] }>(`/segments/${encodeURIComponent(segment.name)}/evaluate`, "GET")).userIds));
  useEffect(() => void read.start(), []);
  return (
    <Modal open title={segment.name} description={z("segmentWhen")} onOpenChange={(on) => !on && open(null)} footer={<Button onClick={() => open(null)}>{z("done")}</Button>}>
      {read.error ? <Alert tone="danger" role="alert">{read.error}</Alert> : null}
      <p role="status">{ids ? z("segmentCount", { count: ids.length }) : read.error ? null : z("segmentReading")}</p>
      {ids?.length ? <ul className="columns">{(all ? ids : ids.slice(0, SHOWN)).map((id) => <li key={id}><code translate="no">{id}</code></li>)}</ul> : null}
      {!all && ids && ids.length > SHOWN ? <Button onClick={() => setAll(true)}>{z("segmentAllOf", { count: ids.length })}</Button> : null}
    </Modal>
  );
}

const OBJECTS = "/zen/metadata/objects";

export function CustomObjectForm({ object }: { object?: CustomObject }) {
  const z = zen.useText();
  const t = tools.useText();
  const open = useOpen();
  const call = useCall();
  const [name, setName] = useState("");
  const [namePlural, setPlural] = useState(object?.namePlural ?? "");
  const [description, setDescription] = useState(object?.description ?? "");
  const save = useAction(async () => {
    const body = { description: description.trim(), ...(namePlural.trim() ? { namePlural: namePlural.trim() } : {}) };
    if (object) await call(`${OBJECTS}/${encodeURIComponent(object.name)}`, "PUT", body, [customObjectsAtom]);
    else await call(OBJECTS, "POST", { name: name.trim(), ...body }, [customObjectsAtom]);
    open(null);
  });
  return (
    <FormModal
      title={object ? z("editFlag", { name: object.name }) : z("newObject")}
      description={object ? undefined : z("newObjectHint")}
      action={object ? t("save") : z("newObject")}
      busy={save.busy}
      error={save.error}
      disabled={!object && !/^[A-Z][A-Za-z0-9]+$/.test(name.trim())}
      onSubmit={() => void save.start()}
    >
      {object ? null : <Field label={t("className")} hint={z("objectNameHint")}><Input autoFocus mono spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} /></Field>}
      <Field label={z("objectPlural")} hint={t("optional")}><Input value={namePlural} onChange={(e) => setPlural(e.target.value)} /></Field>
      <Field label={z("description")} hint={t("optional")}><Input value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
    </FormModal>
  );
}

/** One option a line, `value = what is read`; without the `=`, both are the same. */
export const readOptions = (text: string, before: CustomField["options"] = []) =>
  text.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const at = line.indexOf("=");
    const value = (at < 0 ? line : line.slice(0, at)).trim();
    const { color } = before.find((o) => o.value === value) ?? {};
    return { value, label: (at < 0 ? "" : line.slice(at + 1).trim()) || value, ...(color ? { color } : {}) };
  });
const writeOptions = (options: CustomField["options"] = []) => options.map((o) => (o.label === o.value ? o.value : `${o.value} = ${o.label}`)).join("\n");

export function CustomFieldForm({ object, field }: { object: CustomObject; field?: CustomField }) {
  const z = zen.useText();
  const t = tools.useText();
  const open = useOpen();
  const call = useCall();
  const types = useAtomValue(customTypesAtom).data ?? [];
  const classes = useAtomValue(classNamesAtom);
  const [name, setName] = useState("");
  const [type, setType] = useState(field?.type ?? "String");
  const [label, setLabel] = useState(field?.label ?? "");
  const [required, setRequired] = useState(field?.required === true);
  const [options, setOptions] = useState(writeOptions(field?.options));
  const [targetClass, setTarget] = useState(field?.targetClass ?? "");
  const [currency, setCurrency] = useState(field?.currency ?? "");
  const [maxRating, setMax] = useState(String(field?.maxRating ?? 5));
  const points = type === "Pointer" || type === "Relation";
  const chooses = type === "Select" || type === "MultiSelect";
  const save = useAction(async () => {
    const body = {
      label: label.trim(),
      required,
      ...(points ? { targetClass } : {}),
      ...(chooses ? { options: readOptions(options, field?.options) } : {}),
      ...(type === "Currency" ? { currency: currency.trim().toUpperCase() } : {}),
      ...(type === "Rating" ? { maxRating: Number(maxRating) } : {}),
    };
    const route = `${OBJECTS}/${encodeURIComponent(object.name)}/fields`;
    if (field) await call(`${route}/${encodeURIComponent(field.name)}`, "PUT", body, [customObjectsAtom]);
    else await call(route, "POST", { name: name.trim(), type, ...body }, [customObjectsAtom]);
    open(null);
  });
  return (
    <FormModal
      title={field ? z("editFlag", { name: field.name }) : z("newFieldOf", { name: object.name })}
      description={field ? z("fieldTypeFixed", { type }) : undefined}
      action={field ? t("save") : z("newField")}
      busy={save.busy}
      error={save.error}
      disabled={(!field && !/^[A-Za-z]\w*$/.test(name.trim())) || (points && !targetClass) || (chooses && !options.trim()) ||
        (type === "Currency" && !/^[A-Za-z]{3}$/.test(currency.trim())) || (type === "Rating" && !(Number(maxRating) >= 1))}
      onSubmit={() => void save.start()}
    >
      {field ? null : (
        <>
          <Field label={t("name")} hint={t("nameRules")}><Input autoFocus mono spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label={t("type")}><Select value={type} onValueChange={setType} options={types.map((value) => ({ value, label: value }))} /></Field>
        </>
      )}
      <Field label={z("fieldLabel")} hint={t("optional")}><Input value={label} onChange={(e) => setLabel(e.target.value)} /></Field>
      {points ? <Field label={z("fieldTarget")}><Select value={targetClass} onValueChange={setTarget} options={classes.map((value) => ({ value, label: value }))} /></Field> : null}
      {chooses ? <Field label={z("fieldOptions")} hint={z("fieldOptionsHint")}><Textarea rows={4} autoRows spellCheck={false} value={options} onChange={(e) => setOptions(e.target.value)} /></Field> : null}
      {type === "Currency" ? <Field label={z("fieldCurrency")} hint={z("fieldCurrencyHint")}><Input mono maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value)} /></Field> : null}
      {type === "Rating" ? <Field label={z("fieldMax")}><Input type="number" min={1} step={1} value={maxRating} onChange={(e) => setMax(e.target.value)} /></Field> : null}
      <Checkbox checked={required} onCheckedChange={(v) => setRequired(v === true)}>{z("fieldRequired")}</Checkbox>
    </FormModal>
  );
}
