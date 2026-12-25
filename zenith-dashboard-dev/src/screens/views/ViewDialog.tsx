import { useAtom, useAtomValue } from "jotai";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Checkbox, Field, Input, SegmentedControl, Select, Textarea } from "@zuccadev-labs/zuix/zui";
import { type Bucket, canWriteAtom, classNamesAtom, cloudAtom, type Dialog, type Display, fieldsOfAtom, groupable, type Measure, pipelineOf, type Source, viewsAtom } from "../../state";
import { insight } from "../../i18n/insight";
import { tools } from "../../i18n/tools";
import { zen, type ZenKey } from "../../i18n/zenith";
import { useSlug } from "../../ui/navigation";
import { FormModal } from "../browser/dialogs/FormModal";
import { useOpen } from "../zenith/parts";
import { viewPath } from "./Views";

function readSteps(text: string): Record<string, unknown>[] | undefined {
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) && v.length && v.every((s) => s && typeof s === "object" && !Array.isArray(s)) ? v : undefined;
  } catch {
    return undefined;
  }
}

export default function ViewDialog({ dialog: { view, saved } }: { dialog: Extract<Dialog, { kind: "view" }> }) {
  const z = zen.useText();
  const t = tools.useText();
  const slug = useSlug();
  const navigate = useNavigate();
  const open = useOpen();
  const [views, change] = useAtom(viewsAtom);
  const classes = useAtomValue(classNamesAtom);
  const fieldsOf = useAtomValue(fieldsOfAtom);
  const i = insight.useText();
  const canWrite = useAtomValue(canWriteAtom);
  const from = view?.source;
  const ran = from?.kind === "function" ? from : undefined;
  const [fn, setFn] = useState(ran?.name ?? "");
  const [askText, setAskText] = useState(!!ran?.text);
  const [askFile, setAskFile] = useState(!!ran?.file);
  const [counter, setCounter] = useState(!!view?.showCounter);
  const group = from?.kind === "group" ? from : undefined;
  const [name, setName] = useState(view?.name ?? "");
  const [chosen, setChosen] = useState(view?.className);
  // The classes may arrive after the dialog opens.
  const className = chosen ?? classes.find((c) => !c.startsWith("_")) ?? classes[0] ?? "";
  const [kind, setKind] = useState<Source["kind"]>(from?.kind ?? "group");
  const [by, setBy] = useState(group?.by ?? "");
  const [bucket, setBucket] = useState<Bucket>(group?.bucket ?? "month");
  const [measure, setMeasure] = useState<Measure>(group?.measure ?? "count");
  const [field, setField] = useState(group?.field ?? "");
  const [show, setShow] = useState<Display>(view?.show ?? "table");
  const [text, setText] = useState(from && from.kind !== "function" ? JSON.stringify(pipelineOf(from), null, 2) : "");
  const fields = Object.entries(fieldsOf(className) ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const groups = fields.filter(([, f]) => groupable(f));
  const numbers = fields.filter(([, f]) => f.type === "Number");
  const pick = (list: typeof fields, value: string) => (list.some(([n]) => n === value) ? value : list[0]?.[0] ?? "");
  const byNow = pick(groups, by);
  const fieldNow = pick(numbers, field);
  const isDate = groups.find(([n]) => n === byNow)?.[1].type === "Date";
  const steps = readSteps(text);
  const taken = name.trim() !== saved && views.some((v) => v.name === name.trim());
  const source: Source | false | "" | undefined = kind === "pipeline"
    ? className && steps && { kind, pipeline: steps }
    : kind === "function"
    ? fn.trim() && { kind, name: fn.trim(), ...(askText ? { text: true } : {}), ...(askFile ? { file: true } : {}) }
    : className && byNow && (measure === "count" || fieldNow)
    ? { kind, by: byNow, measure, ...(isDate ? { bucket } : {}), ...(measure === "count" ? {} : { field: fieldNow }) }
    : undefined;
  const save = () => {
    const next = {
      id: view?.id ?? crypto.randomUUID(),
      name: name.trim(),
      className: kind === "function" ? "" : className,
      show: show === "graph" && !view?.graph ? "table" as const : show,
      source: source as Source,
      ...(counter ? { showCounter: true } : {}),
      ...(view?.graph ? { graph: view.graph } : {}),
    };
    change((all) => (saved ? all.map((v) => (v.name === saved ? next : v)) : [...all, next]));
    open(null);
    void navigate(viewPath(slug, next.name));
  };
  const options = (list: typeof fields) => list.map(([n]) => ({ value: n, label: n }));
  return (
    <FormModal title={z(saved ? "editView" : "newView")} action={t("save")} disabled={!name.trim() || taken || !source} onSubmit={save}>
      <Field label={t("name")} error={taken ? z("nameTaken") : undefined}><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label={z("viewKind")}>
        <SegmentedControl
          label={z("viewKind")}
          value={kind}
          onValueChange={(k) => setKind(k as Source["kind"])}
          items={(["group", "pipeline", ...(canWrite || kind === "function" ? ["function" as const] : [])] as const).map((k) => ({ value: k, label: k === "function" ? i("kind_function") : z(`kind_${k}`) }))}
        />
      </Field>
      {kind === "function" ? <FunctionField value={fn} onChange={setFn} /> : (
        <Field label={z("viewClass")}><Select value={className} onValueChange={setChosen} options={classes.map((c) => ({ value: c, label: c }))} /></Field>
      )}
      {kind === "function"
        ? (
          <>
            <Checkbox checked={askText} onCheckedChange={(on) => setAskText(on === true)}>{i("askText")}</Checkbox>
            <Checkbox checked={askFile} onCheckedChange={(on) => setAskFile(on === true)}>{i("askFile")}</Checkbox>
          </>
        )
        : kind === "group"
        ? (
          <>
            <Field label={z("measure")}>
              <Select value={measure} onValueChange={(m) => setMeasure(m as Measure)} options={["count", ...(numbers.length ? ["sum", "avg", "min", "max"] : [])].map((m) => ({ value: m, label: z(`measure_${m}` as ZenKey) }))} />
            </Field>
            {measure === "count" ? null : <Field label={z("measureField")}><Select value={fieldNow} onValueChange={setField} options={options(numbers)} /></Field>}
            <Field label={z("groupBy")}><Select value={byNow} onValueChange={setBy} options={options(groups)} /></Field>
            {isDate
              ? <Field label={z("bucket")}><Select value={bucket} onValueChange={(b) => setBucket(b as Bucket)} options={(["day", "month", "year"] as const).map((b) => ({ value: b, label: z(`bucket_${b}`) }))} /></Field>
              : null}
          </>
        )
        : (
          <Field label={z("pipeline")} hint={z("pipelineHint")} error={text && !steps ? z("pipelineInvalid") : undefined}>
            <Textarea mono spellCheck={false} rows={6} autoRows value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
        )}
      <Field label={z("show")}>
        <SegmentedControl
          label={z("show")}
          value={show}
          onValueChange={(s) => setShow(s as Display)}
          items={(["table", "bars", "line", "pie", ...(view?.graph ? ["graph" as const] : [])] as const).map((s) => ({ value: s, label: s === "pie" || s === "graph" ? i(`show_${s}`) : z(`show_${s}`) }))}
        />
      </Field>
      {kind === "function" && (askText || askFile) ? null : <Checkbox checked={counter} onCheckedChange={(on) => setCounter(on === true)}>{i("showCounter")}</Checkbox>}
    </FormModal>
  );
}

/** The functions Cloud Code registered; when they cannot be listed, the name is typed. */
function FunctionField({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  const i = insight.useText();
  const { data } = useAtomValue(cloudAtom);
  const names = [...new Set([...data?.functions.map((f) => f.name) ?? [], ...(value ? [value] : [])])];
  return (
    <Field label={i("functionName")} hint={i("functionHint")}>
      {data?.functions.length
        ? <Select searchable value={value} onValueChange={onChange} options={names.map((n) => ({ value: n, label: n }))} />
        : <Input mono spellCheck={false} autoCapitalize="none" value={value} onChange={(e) => onChange(e.target.value)} />}
    </Field>
  );
}
