import { useAtomValue, useStore } from "jotai";
import { useRef, useState } from "react";
import { Alert, Button, Checkbox, Field, FileUpload, Progress, SegmentedControl, Select, useToast } from "@zuccadev-labs/zuix/zui";
import type { BatchOperation, BatchResult } from "@core/api/zenith";
import { type ImportPlan, planCsv, planJson } from "@core/parse/csv";
import type { Field as ClassField } from "@core/parse/types";
import { InvalidValue } from "@core/parse/values";
import { localeAtom } from "@core/state/preferences";
import { useAction } from "@core/ui/use-action";
import { type TextKey, texts } from "../../../i18n";
import {
  assumedSchemaAtom,
  canEditSchemaAtom,
  columnsAtom,
  countAtom,
  countsAtom,
  type Dialog,
  dialogAtom,
  reloadRowsAtom,
  schemaAtom,
  schemasAtom,
  serverFeaturesAtom,
  viewAtom,
  whereAtom,
  zenithAtom,
} from "../../../state";
import { collect, download, type Format } from "../export";
import { FormModal } from "./FormModal";

export function ExportDialog({ dialog: { ids } }: { dialog: Extract<Dialog, { kind: "export" }> }) {
  const t = texts.useText();
  const { toast } = useToast();
  const store = useStore();
  const locale = useAtomValue(localeAtom);
  const zenith = useAtomValue(zenithAtom)!;
  const { className, fields } = useAtomValue(schemaAtom)!;
  const { filters, relation } = useAtomValue(viewAtom);
  const where = useAtomValue(whereAtom);
  const count = useAtomValue(countAtom).data;
  const columns = useAtomValue(columnsAtom);
  const [format, setFormat] = useState<Format>("csv");
  const [which, setWhich] = useState<"visible" | "all">("all");
  const [done, setDone] = useState<number>();
  const cancel = useRef<AbortController>(null);
  const total = ids?.length ?? count;
  const number = new Intl.NumberFormat(locale);
  const run = useAction(async () => {
    const control = new AbortController();
    cancel.current = control;
    setDone(0);
    try {
      const names = columns.filter((c) => (which === "all" || c.visible) && fields[c.name]!.type !== "Relation").map((c) => c.name);
      const query = ids ? { objectId: { $in: [...ids] } } : where;
      const { parts, rows } = await collect(zenith.each(className, query, control.signal), format, names, setDone);
      download(`${className}.${format}`, parts, format === "csv" ? "text/csv" : "application/json");
      toast({ title: t("exported", { count: rows }), intent: "success" });
      store.set(dialogAtom, null);
    } catch (e) {
      if (!control.signal.aborted) throw e;
    } finally {
      setDone(undefined);
    }
  });
  return (
    <FormModal
      size="sm"
      title={t("exportTitle", { name: className })}
      description={total === undefined
        ? undefined
        : t(ids ? "exportSelected" : filters.length || relation ? "exportFiltered" : "exportAll", { count: total })}
      action={t("export")}
      busy={run.busy}
      error={run.error}
      onSubmit={() => void run.start()}
    >
      <Field label={t("format_")}>
        <SegmentedControl
          label={t("format_")}
          value={format}
          onValueChange={(v) => setFormat(v as Format)}
          items={[{ value: "csv", label: "CSV" }, { value: "json", label: "JSON" }]}
        />
      </Field>
      <Field label={t("columns")}>
        <SegmentedControl
          label={t("columns")}
          value={which}
          onValueChange={(v) => setWhich(v as "visible" | "all")}
          items={[{ value: "all", label: t("allColumns") }, { value: "visible", label: t("visibleColumns") }]}
        />
      </Field>
      {done === undefined ? null : (
        <div className="dash-row">
          <Progress label={t("exporting", { count: number.format(done) })} value={total ? done : null} max={total || undefined} />
          <Button size="sm" variant="ghost" onClick={() => cancel.current?.abort()}>{t("stop")}</Button>
        </div>
      )}
    </FormModal>
  );
}

/** The server's classes that Zenith imports; `_User` lives in engine-auth and goes object by object. */
const SERVER_CLASSES = new Set(["_Role", "_Installation", "_Product"]);

const planOf = (file: File, text: string, fields: Record<string, ClassField>): ImportPlan =>
  /\.json$/i.test(file.name) ? planJson(text, fields) : planCsv(text, fields);

const MAX_FILE = 50 * 1024 * 1024;

export function ImportDialog() {
  const t = texts.useText();
  const { toast } = useToast();
  const store = useStore();
  const zenith = useAtomValue(zenithAtom)!;
  const { className, fields } = useAtomValue(schemaAtom)!;
  const imports = useAtomValue(serverFeaturesAtom).schemas?.exportClass === true;
  const whole = imports && !zenith.asUser && (className[0] !== "_" || SERVER_CLASSES.has(className));
  const editable = useAtomValue(canEditSchemaAtom) && !useAtomValue(assumedSchemaAtom);
  const [triggers, setTriggers] = useState(false);
  const [ids, setIds] = useState<"keep" | "new">("keep");
  const [dates, setDates] = useState(true);
  const [duplicates, setDuplicates] = useState<"overwrite" | "skip" | "fail">("overwrite");
  const [columns, setColumns] = useState<"create" | "ignore" | "fail">("ignore");
  const [stop, setStop] = useState(false);
  const [text, setText] = useState("");
  const [file, setFile] = useState<File>();
  const [plan, setPlan] = useState<ImportPlan>();
  const [unread, setUnread] = useState<string>();
  const [done, setDone] = useState<number>();
  const [result, setResult] = useState<BatchResult & { left: number }>();
  const read = async (chosen: File) => {
    setFile(chosen);
    setPlan(undefined);
    setResult(undefined);
    setUnread(undefined);
    try {
      const content = await chosen.text();
      setText(content);
      setPlan(planOf(chosen, content, fields));
    } catch (e) {
      setUnread(t(`invalid_${e instanceof InvalidValue ? e.reason : "json"}` as TextKey));
    }
  };
  const updates = ids === "new" ? 0 : plan?.rows.filter((r) => r.objectId).length ?? 0;
  const creates = columns === "create" ? Object.entries(plan?.creatable ?? {}) : [];
  const refused = columns === "fail" && !!plan?.unknown.length;
  const run = useAction(async () => {
    let rows = plan!.rows;
    if (creates.length) {
      await zenith.editFields(className, plan!.creatable);
      store.set(schemasAtom);
      const full = planOf(file!, text, { ...fields, ...plan!.creatable });
      if (full.problems.length) return setPlan(full);
      rows = full.rows;
    }
    if (ids === "new") rows = rows.map(({ objectId: _id, ...r }) => r);
    if (!dates) rows = rows.map(({ dates: _dates, ...r }) => r);
    let skipped = 0;
    if (updates && duplicates !== "overwrite") {
      const there = await zenith.existing(className, rows.flatMap((r) => r.objectId ?? []));
      if (there.size && duplicates === "fail") {
        throw new Error(t("importDuplicates", { count: there.size, ids: [...there].slice(0, 5).join(", ") }));
      }
      skipped = rows.length;
      rows = rows.filter((r) => !r.objectId || !there.has(r.objectId));
      skipped -= rows.length;
    }
    const operations = () => rows.map((r): BatchOperation =>
      r.objectId
        ? { method: "PUT", path: `/classes/${className}/${r.objectId}`, body: r.data }
        : { method: "POST", path: `/classes/${className}`, body: r.data }
    );
    setDone(0);
    try {
      const answer = whole
        ? await zenith.import(className, rows, { triggers, stop, insert: duplicates !== "overwrite" }, setDone)
        : await zenith.batch(operations(), setDone, stop);
      if (answer.failed.length) {
        setResult({ ...answer, left: rows.length - answer.done - answer.failed.length });
        return;
      }
      toast({ title: t("imported", { count: answer.done }), description: skipped ? t("importSkipped", { count: skipped }) : undefined, intent: "success" });
      store.set(dialogAtom, null);
    } finally {
      setDone(undefined);
      store.set(reloadRowsAtom);
      store.set(countsAtom);
    }
  });
  return (
    <FormModal
      title={t("importTitle", { name: className })}
      description={t(whole ? "importWholeHint" : "importHint")}
      action={plan ? t("importRows", { count: plan.rows.length }) : t("import")}
      busy={run.busy}
      error={run.error}
      disabled={!plan?.rows.length || plan.problems.length > 0 || !!result || refused}
      onSubmit={() => void run.start()}
    >
      <FileUpload
        label={file ? file.name : t("chooseImport")}
        hint={t("importFormats")}
        accept=".csv,.json"
        maxSize={MAX_FILE}
        invalid={!!unread || !!plan?.problems.length}
        disabled={run.busy}
        onFiles={([chosen]) => chosen && void read(chosen)}
        onReject={() => setUnread(t("importRejected"))}
      />
      {unread ? <Alert tone="danger" role="alert" title={t("fileUnread")}>{unread}</Alert> : null}
      {plan && !plan.problems.length && !result
        ? <p role="status">{t(whole ? "importWholePlan" : "importPlan", { created: plan.rows.length - updates, updated: updates })}</p>
        : null}
      {result ? null : (
        <>
          <div className="dash-pair">
            <Field label={t("importIds")}>
              <Select value={ids} onValueChange={(v) => setIds(v as typeof ids)} options={(["keep", "new"] as const).map((v) => ({ value: v, label: t(`importIds_${v}`) }))} />
            </Field>
            {updates
              ? (
                <Field label={t("importExisting")}>
                  <Select
                    value={duplicates}
                    onValueChange={(v) => setDuplicates(v as typeof duplicates)}
                    options={(["overwrite", "skip", "fail"] as const).map((v) => ({ value: v, label: t(`importExisting_${v}`) }))}
                  />
                </Field>
              )
              : null}
            {plan?.unknown.length
              ? (
                <Field label={t("importUnknown")}>
                  <Select
                    value={columns}
                    onValueChange={(v) => setColumns(v as typeof columns)}
                    options={[...(editable ? ["create" as const] : []), "ignore" as const, "fail" as const].map((v) => ({ value: v, label: t(`importUnknown_${v}`) }))}
                  />
                </Field>
              )
              : null}
          </div>
          {whole ? <Checkbox checked={dates} onCheckedChange={(on) => setDates(on === true)}>{t("importDates")}</Checkbox> : null}
          {whole ? <Checkbox checked={triggers} onCheckedChange={(on) => setTriggers(on === true)}>{t("importTriggers")}</Checkbox> : null}
          <Checkbox checked={stop} onCheckedChange={(on) => setStop(on === true)} description={t("importStopHint")}>{t("importStop")}</Checkbox>
        </>
      )}
      {creates.length && !result
        ? <Alert tone="info" title={t("importCreates")}>{creates.map(([n, f]) => `${n} (${f.targetClass ?? t(`type_${f.type}` as TextKey)})`).join(", ")}</Alert>
        : null}
      {plan?.unknown.some((n) => columns !== "create" || !Object.hasOwn(plan.creatable, n))
        ? (
          <Alert tone={refused ? "danger" : "warning"} title={t(refused ? "importUnknownRefused" : "unknownColumns")}>
            {plan.unknown.filter((n) => columns !== "create" || !Object.hasOwn(plan.creatable, n)).join(", ")}
          </Alert>
        )
        : null}
      {plan?.problems.length
        ? (
          <Alert tone="danger" role="alert" title={t("importProblems", { count: plan.problems.length })}>
            <ul className="reasons">
              {plan.problems.slice(0, 8).map((p) => (
                <li key={`${p.row}-${p.field}`}>
                  {t("importProblem", { row: p.row, field: p.field })} {t(`invalid_${p.reason}` as TextKey)}
                </li>
              ))}
            </ul>
          </Alert>
        )
        : null}
      {done === undefined ? null : <Progress label={t("importing")} value={done} max={plan?.rows.length || 1} />}
      {result
        ? (
          <Alert tone="warning" role="alert" title={t("batchPartial", { done: result.done, failed: result.failed.length })}>
            <ul className="reasons">
              {result.left ? <li>{t("importLeft", { count: result.left })}</li> : null}
              {result.failed.slice(0, 8).map((f) => <li key={f.index}>{t("rowNumber", { row: f.index + 1 })} {f.error}</li>)}
            </ul>
          </Alert>
        )
        : null}
    </FormModal>
  );
}
