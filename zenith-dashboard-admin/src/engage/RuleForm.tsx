/** Writes an automation of the team: when, only if, and then. */
import { useAtomValue, useSetAtom } from "jotai";
import { useRef, useState } from "react";
import { Button, Combobox, Field, IconButton, Input, NativeSelect, Textarea, useToast } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { bookTexts, valueLabel } from "../books/texts";
import { zenithAtom } from "../state";
import { useLinks } from "../ui/links";
import { Loaded } from "../ui/Loaded";
import { Figure } from "../ui/Figure";
import { type About, ABOUTS, AUTOMATIONS, type Condition, fieldsOf, type Mate, matesAtom, opsOf, type Rule, rulePath, type Step } from "./data";
import { engageTexts, fieldName } from "./texts";

const MAX = 5;
type Row<T> = T & { key: number };
type Line = Row<Omit<Condition, "value"> & { value: string | number | null }>;

const without = <T,>(all: Row<T>[], key: number) => all.filter((x) => x.key !== key);

/** The field of a condition as this form offers it; one Zenith took from elsewhere is shown by the kind of its value. */
const kindOf = (about: About, c: { field: string; value: unknown }) =>
  fieldsOf(about).find((f) => f.name === c.field) ?? { name: c.field, kind: typeof c.value === "number" ? "number" as const : "text" as const, choices: undefined };

function Conditions({ about, when, value, tried, onChange }: {
  about: About;
  when: NonNullable<Rule["when"]>;
  value: Line[];
  tried: boolean;
  onChange: (value: Line[]) => void;
}) {
  const t = engageTexts.useText();
  const b = bookTexts.useText();
  const next = useRef(value.length);
  const set = (key: number, change: Partial<Line>) => onChange(value.map((c) => c.key === key ? { ...c, ...change } : c));
  const fresh = (field: string): Omit<Line, "key"> => {
    const f = kindOf(about, { field, value: "" });
    return { field, op: opsOf(f.kind, about, when)[0]!, value: f.kind === "choice" ? f.choices![0]! : f.kind === "number" ? null : "" };
  };
  return (
    <fieldset className="lines">
      <legend>{t("onlyIf")}</legend>
      <p className="quiet">{t("conditionsHint")}{about === "deal" && when === "updated" ? ` ${t("onlyChanges")}` : ""}</p>
      {value.map((c, i) => {
        const f = kindOf(about, c);
        const fields = fieldsOf(about);
        const missing = tried && (c.value === null || c.value === "");
        return (
          <div className="lines__row rule-condition" key={c.key} role="group" aria-label={t("condition", { n: i + 1 })}>
            <Field label={t("field")}>
              <NativeSelect
                value={c.field}
                onChange={(e) => set(c.key, fresh(e.target.value))}
                options={(fields.some((x) => x.name === f.name) ? fields : [f, ...fields]).map((x) => ({ value: x.name, label: fieldName(b, about, x.name) }))}
              />
            </Field>
            <Field label={t("compare")}>
              <NativeSelect
                value={c.op}
                onChange={(e) => set(c.key, { op: e.target.value as Condition["op"] })}
                options={opsOf(f.kind, about, when).map((op) => ({ value: op, label: t(`op_${op}`) }))}
              />
            </Field>
            <Field label={t("value")} error={missing ? t("required") : undefined}>
              {f.kind === "choice"
                ? (
                  <NativeSelect
                    value={String(c.value)}
                    onChange={(e) => set(c.key, { value: e.target.value })}
                    options={f.choices!.map((v) => ({ value: v, label: valueLabel(b, v) }))}
                  />
                )
                : f.kind === "number"
                ? <Figure kind="money" value={typeof c.value === "number" ? c.value : null} onChange={(v) => set(c.key, { value: v })} invalid={missing} />
                : <Input maxLength={300} autoComplete="off" value={String(c.value ?? "")} onChange={(e) => set(c.key, { value: e.target.value })} />}
            </Field>
            <IconButton icon="trash" variant="ghost" label={t("removeCondition", { n: i + 1 })} onClick={() => onChange(without(value, c.key))} />
          </div>
        );
      })}
      {value.length < MAX
        ? (
          <div>
            <Button
              size="sm"
              variant="ghost"
              icon="plus"
              onClick={() => onChange([...value, { ...fresh(fieldsOf(about).find((f) => f.kind === "choice")?.name ?? fieldsOf(about)[0]!.name), key: next.current++ }])}
            >
              {t("addCondition")}
            </Button>
          </div>
        )
        : null}
    </fieldset>
  );
}

function Mates({ mates, value, onChange }: { mates: Mate[]; value: string; onChange: (id: string) => void }) {
  const t = engageTexts.useText();
  return (
    <Combobox
      value={mates.some((m) => m.objectId === value) ? value : null}
      options={mates.map((m) => ({ value: m.objectId, label: m.username }))}
      onValueChange={(id) => onChange(id ?? "")}
      placeholder={t("choosePerson")}
    />
  );
}

function StepFields({ step, n, mates, tried, only, onChange, onRemove }: {
  step: Row<Step>;
  n: number;
  mates: Mate[];
  tried: boolean;
  only: boolean;
  onChange: (change: Partial<Step>) => void;
  onRemove: () => void;
}) {
  const t = engageTexts.useText();
  const task = step.type === "create_task";
  const whom = (task ? step.assignTo : step.userId) ?? "";
  const miss = (text: string | undefined) => tried && !text?.trim() ? t("required") : undefined;
  return (
    <div className="rule-step" role="group" aria-label={t("step", { n })}>
      <Field label={t("kind")}>
        <NativeSelect
          value={step.type}
          onChange={(e) => {
            const type = e.target.value as Step["type"];
            onChange(type === "create_task" ? { type, assignTo: whom, userId: undefined, body: undefined } : { type, userId: whom, assignTo: undefined, priority: undefined, dueInDays: undefined });
          }}
          options={(["create_task", "send_notification"] as const).map((s) => ({ value: s, label: t(`s_${s}`) }))}
        />
      </Field>
      <Field label={t("forWhom")} hint={t("forWhomHint")} required error={tried && !mates.some((m) => m.objectId === whom) ? t("required") : undefined}>
        <Mates mates={mates} value={whom} onChange={(id) => onChange(task ? { assignTo: id } : { userId: id })} />
      </Field>
      <Field label={t(task ? "task" : "noticeTitle")} required error={miss(step.title)}>
        <Input maxLength={300} autoComplete="off" value={step.title} onChange={(e) => onChange({ title: e.target.value })} />
      </Field>
      {task
        ? (
          <div className="rule-step__pair">
            <Field label={t("priority")}>
              <NativeSelect
                value={step.priority ?? "medium"}
                onChange={(e) => onChange({ priority: e.target.value })}
                options={(["low", "medium", "high", "urgent"] as const).map((p) => ({ value: p, label: t(`p_${p}`) }))}
              />
            </Field>
            <Field label={t("dueIn")} hint={t("dueInHint")}>
              <Figure kind="whole" max={365} value={step.dueInDays ?? null} onChange={(d) => onChange({ dueInDays: d || undefined })} />
            </Field>
          </div>
        )
        : (
          <Field label={t("noticeBody")} hint={t("withRecord")} required error={miss(step.body)}>
            <Textarea rows={2} maxLength={2000} value={step.body ?? ""} onChange={(e) => onChange({ body: e.target.value })} />
          </Field>
        )}
      {only ? null : <div><Button size="sm" variant="ghost" icon="trash" onClick={onRemove}>{t("removeStep", { n })}</Button></div>}
    </div>
  );
}

function Form({ rule, mates, onClose, onDone }: { rule?: Rule; mates: Mate[]; onClose: () => void; onDone: () => void }) {
  const t = engageTexts.useText();
  const { toast } = useToast();
  const links = useLinks();
  const zenith = useAtomValue(zenithAtom)!;
  const [name, setName] = useState(rule?.name ?? "");
  const [starts, setStarts] = useState(`${rule?.about ?? "deal"}_${rule?.when ?? "updated"}`);
  const [about, when] = starts.split("_") as [About, NonNullable<Rule["when"]>];
  const [conditions, setConditions] = useState<Line[]>(() => (rule?.conditions ?? []).map((c, key) => ({ ...c, key })));
  const [steps, setSteps] = useState<Row<Step>[]>(() => (rule?.actions ?? [{ type: "create_task", title: "" } as Step]).map((s, key) => ({ ...s, key })));
  const nextStep = useRef(steps.length);
  const [tried, setTried] = useState(false);
  const whole = (s: Step) => s.title.trim() && mates.some((m) => m.objectId === (s.type === "create_task" ? s.assignTo : s.userId)) && (s.type === "create_task" || s.body?.trim());
  return (
    <Ask
      size="lg"
      title={t(rule ? "editRule" : "newRule")}
      hint={t("newRuleHint")}
      action={t(rule ? "save" : "createRule")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!name.trim() || conditions.some((c) => c.value === null || c.value === "") || !steps.every(whole)) return;
        const body = {
          name: name.trim(),
          about,
          when,
          conditions: conditions.map(({ key: _, ...c }) => c),
          actions: steps.map(({ key: _, ...s }) => s),
        };
        const made = await zenith.call<Rule>(rule ? rulePath(rule.objectId) : AUTOMATIONS, { method: rule ? "PUT" : "POST", body });
        toast({ title: t(rule ? "saved" : "ruleCreated"), intent: "success" });
        onDone();
        if (!rule) links.go(`automations/${made.objectId}`);
      }}
    >
      <Field label={t("name")} required error={tried && !name.trim() ? t("required") : undefined}>
        <Input name="name" maxLength={200} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label={t("whenIt")}>
        <NativeSelect
          name="starts"
          value={starts}
          onChange={(e) => {
            setStarts(e.target.value);
            // The fields and the comparisons are others.
            setConditions([]);
          }}
          options={ABOUTS.flatMap((a) => (["created", "updated"] as const).map((w) => ({ value: `${a}_${w}`, label: t(`is_${a}_${w}`) })))}
        />
      </Field>
      <Conditions about={about} when={when} value={conditions} tried={tried} onChange={setConditions} />
      <fieldset className="lines">
        <legend>{t("then")}</legend>
        {steps.map((s, i) => (
          <StepFields
            key={s.key}
            step={s}
            n={i + 1}
            mates={mates}
            tried={tried}
            only={steps.length === 1}
            onChange={(change) => setSteps(steps.map((x) => x.key === s.key ? { ...x, ...change } : x))}
            onRemove={() => setSteps(without(steps, s.key))}
          />
        ))}
        {steps.length < MAX
          ? <div><Button size="sm" variant="ghost" icon="plus" onClick={() => setSteps([...steps, { type: "create_task", title: "", key: nextStep.current++ }])}>{t("addStep")}</Button></div>
          : null}
      </fieldset>
    </Ask>
  );
}

export function RuleForm(props: { rule?: Rule; onClose: () => void; onDone: () => void }) {
  const mates = useAtomValue(matesAtom);
  const reload = useSetAtom(matesAtom);
  if (mates.data) return <Form {...props} mates={mates.data} />;
  return mates.status === "error" ? <Loaded of={mates} reload={reload}>{() => null}</Loaded> : null;
}
