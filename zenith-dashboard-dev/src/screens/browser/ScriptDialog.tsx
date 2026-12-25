import { useSetAtom } from "jotai";
import { useEffect, useRef, useState } from "react";
import { Alert, Checkbox, CodeBlock, ErrorBoundary, Field, Input, SegmentedControl, Select, Switch, useToast } from "@zuccadev-labs/zuix/zui";
import { coreTexts, describeError } from "@core/i18n/core";
import { useAction } from "@core/ui/use-action";
import {
  type Dialog,
  dialogAtom,
  type FormElement,
  inBatches,
  keyOf,
  readForm,
  reloadRowsAtom,
  runScriptAtom,
  type ScriptForm,
  startOf,
} from "../../state";
import { tools } from "../../i18n/tools";
import { zen } from "../../i18n/zenith";
import { FormModal } from "./dialogs/FormModal";

type Asked = { form: ScriptForm; payload: unknown };

/**
 * Runs a script of the configuration on one row or on each of the chosen ones. As in Parse Dashboard, the first row
 * goes alone: when the function answers with a form, it is asked once and another function takes it for every row.
 */
export default function ScriptDialog({ dialog: { script, className, ids, field } }: { dialog: Extract<Dialog, { kind: "script" }> }) {
  const z = zen.useText();
  const t = tools.useText();
  const c = coreTexts.useText();
  const { toast } = useToast();
  const execute = useSetAtom(runScriptAtom);
  const reload = useSetAtom(reloadRowsAtom);
  const close = useSetAtom(dialogAtom);
  const [answer, setAnswer] = useState<string>();
  const [asked, setAsked] = useState<Asked>();
  const [values, setValues] = useState<Record<string, unknown>>({});
  const size = script.executionBatchSize ?? 1;

  /** Tells what each row gave; the rows that failed are an error, with the others done. */
  const finish = (results: PromiseSettledResult<unknown>[]) => {
    const good = results.filter((r) => r.status === "fulfilled").map((r) => r.value);
    const said = good.filter((a) => a !== undefined && a !== null && a !== "");
    if (good.length) {
      reload();
      toast({ title: z("scriptDone", { name: script.title, count: good.length }), intent: "success" });
    }
    if (said.length) setAnswer(typeof said[0] === "string" && said.length === 1 ? said[0] : JSON.stringify(ids.length === 1 ? said[0] : said, null, 2));
    const bad = results.flatMap((r, i) => (r.status === "rejected" ? [`${ids[i]}: ${describeError(r.reason, c)}`] : []));
    if (bad.length) throw ids.length === 1 ? (results[0] as PromiseRejectedResult).reason : new Error(bad.join("\n"));
    if (!said.length) close(null);
  };
  const run = useAction(async () => {
    const more = field ? { selectedField: field } : {};
    if (asked) {
      const name = asked.form.cloudCodeFunction || script.cloudCodeFunction;
      const results = await inBatches(ids, size, (id) => execute(name, className, id, { ...more, payload: asked.payload, formData: values }));
      setAsked(undefined);
      return finish(results);
    }
    const one = (id: string) => execute(script.cloudCodeFunction, className, id, more);
    const [first] = await inBatches(ids.slice(0, 1), 1, one);
    const form = first!.status === "fulfilled" ? readForm(first!.value) : undefined;
    if (form) {
      setValues(Object.fromEntries(form.form.elements.map((e, i) => [keyOf(e, i), startOf(e)])));
      return setAsked(form);
    }
    finish([first!, ...await inBatches(ids.slice(1), size, one)]);
  });
  // Without `showConfirmationDialog` it starts at once, as in Parse Dashboard. This stays on screen for its answer.
  const started = useRef(false);
  useEffect(() => {
    if (script.showConfirmationDialog || started.current) return;
    started.current = true;
    void run.start();
  }, [script, run]);
  return (
    <FormModal
      size={answer ? "md" : "sm"}
      title={asked ? asked.form.title || script.title : z("runScript", { name: script.title })}
      description={z("runScriptOn", { count: ids.length })}
      action={t(asked ? "send" : "run")}
      danger={script.confirmationDialogStyle === "critical"}
      busy={run.busy}
      error={run.error}
      onSubmit={() => void run.start()}
    >
      <ErrorBoundary resetKey={asked} fallback={() => <Alert tone="danger" role="alert">{z("formBroken")}</Alert>}>
        {asked?.form.elements.map((e, i) => {
          const key = keyOf(e, i);
          return <Element key={key} element={e} value={values[key]} onChange={(v) => setValues((now) => ({ ...now, [key]: v }))} />;
        })}
      </ErrorBoundary>
      {answer ? <div role="status"><CodeBlock label={t("result")} title={t("result")} code={answer} wrap maxHeight="20rem" /></div> : null}
    </FormModal>
  );
}

function Element({ element: e, value, onChange }: { element: FormElement; value: unknown; onChange: (value: unknown) => void }) {
  const label = e.label || e.name || e.element;
  switch (e.element) {
    case "dropDown": {
      // The values may be of any type: the control takes their place in the list.
      const items = e.items ?? [];
      return (
        <Field label={label} hint={e.description}>
          <Select
            value={String(items.findIndex((x) => x.value === value))}
            options={items.map((x, i) => ({ value: String(i), label: String(x.title ?? x.value) }))}
            onValueChange={(i) => onChange(items[Number(i)]?.value)}
          />
        </Field>
      );
    }
    case "textInput":
      return (
        <Field label={label} hint={e.description}>
          <Input placeholder={e.placeholder} value={String(value ?? "")} onChange={(x) => onChange(x.target.value)} />
        </Field>
      );
    case "checkbox":
      return <Checkbox description={e.description} checked={value === true} onCheckedChange={(on) => onChange(on === true)}>{label}</Checkbox>;
    case "toggle":
      return e.labelTrue || e.labelFalse
        ? (
          <Field label={label} hint={e.description}>
            <SegmentedControl
              label={label}
              value={String(value === true)}
              onValueChange={(v) => onChange(v === "true")}
              items={[{ value: "false", label: e.labelFalse || "No" }, { value: "true", label: e.labelTrue || "Yes" }]}
            />
          </Field>
        )
        : <Switch description={e.description} checked={value === true} onCheckedChange={onChange}>{label}</Switch>;
    default:
      return null;
  }
}
