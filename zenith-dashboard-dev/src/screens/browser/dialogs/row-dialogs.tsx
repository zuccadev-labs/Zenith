import { useAtomValue, useSetAtom, useStore } from "jotai";
import { useState } from "react";
import { Alert, Field, Input, Progress, Select, useToast } from "@zuccadev-labs/zuix/zui";
import type { BatchResult } from "@core/api/zenith";
import { pointer, SERVER_FIELDS } from "@core/parse/types";
import { useAction } from "@core/ui/use-action";
import { texts } from "../../../i18n";
import {
  type Dialog,
  countsAtom,
  dialogAtom,
  reloadRowsAtom,
  rowsAtom,
  savedFiltersAtom,
  settingsAtom,
  schemaAtom,
  selectionAtom,
  viewAtom,
  zenithAtom,
} from "../../../state";
import { typeLabel } from "../Cell";
import { PointerPicker } from "../editors/PointerPicker";
import { type Draft, ValueEditor } from "../editors/ValueEditor";
import { update } from "../Grid";
import { FormModal } from "./FormModal";

type Of<K extends Dialog["kind"]> = Extract<Dialog, { kind: K }>;

export function ValueDialog({ dialog: { className, row, field: name } }: { dialog: Of<"value"> }) {
  const t = texts.useText();
  const store = useStore();
  const field = useAtomValue(schemaAtom)!.fields[name]!;
  const zenith = useAtomValue(zenithAtom)!;
  const [draft, setDraft] = useState<Draft | null>(null);
  const save = useAction(async () => {
    const value = draft!.value === undefined ? { __op: "Delete" } : draft!.value;
    store.set(rowsAtom, await update(zenith, className, row, { [name]: value }));
    store.set(dialogAtom, null);
  });
  const missing = field.required && draft && (draft.value === undefined || draft.value === "");
  return (
    <FormModal
      title={<span translate="no">{name}</span>}
      description={field.type === "ACL" ? t("objectPermissions") : typeLabel(field, t)}
      action={t("saveChanges")}
      busy={save.busy}
      error={save.error}
      disabled={!draft || !!draft.problem || !!missing}
      onSubmit={() => void save.start()}
    >
      <div className="object__field">
        <ValueEditor
          id="value-editor"
          label={name}
          autoFocus
          field={field}
          value={draft ? draft.value : row[name] ?? undefined}
          onChange={setDraft}
        />
        {missing ? <p className="picker__error" role="alert">{t("fieldRequired")}</p> : null}
      </div>
    </FormModal>
  );
}

/** What a batch left undone, with Zenith's reasons grouped. */
function Leftover({ result }: { result: BatchResult }) {
  const t = texts.useText();
  const reasons = new Map<string, number>();
  for (const f of result.failed) reasons.set(f.error, (reasons.get(f.error) ?? 0) + 1);
  return (
    <Alert tone="warning" role="alert" title={t("batchPartial", { done: result.done, failed: result.failed.length })}>
      <ul className="reasons">
        {[...reasons].slice(0, 5).map(([why, count]) => <li key={why}>{why} ({count})</li>)}
      </ul>
    </Alert>
  );
}

function useBatch(done: (count: number) => string) {
  const store = useStore();
  const zenith = useAtomValue(zenithAtom)!;
  const { toast } = useToast();
  const [progress, setProgress] = useState<number>();
  const [leftover, setLeftover] = useState<BatchResult>();
  const action = useAction(async (operations: Parameters<typeof zenith.batch>[0]) => {
    setLeftover(undefined);
    setProgress(0);
    try {
      const result = await zenith.batch(operations, setProgress);
      if (result.failed.length) {
        setLeftover(result);
        return;
      }
      toast({ title: done(result.done), intent: "success" });
      store.set(selectionAtom, []);
      store.set(dialogAtom, null);
    } finally {
      setProgress(undefined);
      store.set(reloadRowsAtom);
      store.set(countsAtom);
    }
  });
  return { ...action, progress, leftover };
}

export function DeleteRowsDialog({ dialog: { className, ids } }: { dialog: Of<"deleteRows"> }) {
  const t = texts.useText();
  const batch = useBatch((count) => t("rowsDeleted", { count }));
  return (
    <FormModal
      size="sm"
      danger
      title={t("deleteRowsTitle", { count: ids.length })}
      description={t("cannotUndo")}
      action={t("deleteRows", { count: ids.length })}
      busy={batch.busy}
      error={batch.error}
      disabled={!!batch.leftover}
      onSubmit={() => void batch.start(ids.map((id) => ({ method: "DELETE", path: `/classes/${className}/${id}` })))}
    >
      {batch.progress === undefined || ids.length <= 50
        ? null
        : <Progress label={t("deleting")} value={batch.progress} max={ids.length} />}
      {batch.leftover ? <Leftover result={batch.leftover} /> : null}
    </FormModal>
  );
}

export function SetFieldDialog({ dialog: { className, ids } }: { dialog: Of<"setField"> }) {
  const t = texts.useText();
  const { fields } = useAtomValue(schemaAtom)!;
  const names = Object.keys(fields).filter((n) => !SERVER_FIELDS.has(n) && fields[n]!.type !== "Relation");
  const [name, setName] = useState("");
  const [draft, setDraft] = useState<Draft>({ value: undefined });
  const batch = useBatch((count) => t("rowsChanged", { count }));
  const field = fields[name];
  const clearing = draft.value === undefined;
  return (
    <FormModal
      title={t("setFieldTitle", { count: ids.length })}
      action={t(field && clearing ? "clearInRows" : "changeRows", { count: ids.length })}
      busy={batch.busy}
      error={batch.error}
      disabled={!field || !!draft.problem || !!(field.required && clearing)}
      onSubmit={() =>
        void batch.start(ids.map((id) => ({
          method: "PUT",
          path: `/classes/${className}/${id}`,
          body: { [name]: clearing ? { __op: "Delete" } : draft.value },
        })))}
    >
      <Field label={t("field")}>
        <Select
          searchable
          value={name}
          placeholder={t("choose")}
          options={names.map((n) => ({ value: n, label: n }))}
          onValueChange={(n) => {
            setName(n);
            setDraft({ value: undefined });
          }}
        />
      </Field>
      {field
        ? (
          <div className="object__field" key={name}>
            <label htmlFor="bulk-value">{t("newValue")} <span className="object__type">{typeLabel(field, t)}</span></label>
            <ValueEditor id="bulk-value" label={t("newValue")} field={field} value={draft.value} onChange={setDraft} />
          </div>
        )
        : null}
      {batch.leftover ? <Leftover result={batch.leftover} /> : null}
    </FormModal>
  );
}

export function RelateDialog() {
  const t = texts.useText();
  const store = useStore();
  const zenith = useAtomValue(zenithAtom)!;
  const { relation } = useAtomValue(viewAtom);
  const { className } = useAtomValue(schemaAtom)!;
  const [id, setId] = useState<string | null>(null);
  const save = useAction(async () => {
    // The id may be typed by hand: Zenith would link one that does not exist.
    await zenith.get(className, id!);
    await zenith.update(relation!.className, relation!.objectId, {
      [relation!.key]: { __op: "AddRelation", objects: [pointer(className, id!)] },
    });
    store.set(reloadRowsAtom);
    store.set(dialogAtom, null);
  });
  if (!relation) return null;
  return (
    <FormModal
      title={t("relateTitle", { name: relation.key })}
      action={t("addToRelation")}
      busy={save.busy}
      error={save.error}
      disabled={!id}
      onSubmit={() => void save.start()}
    >
      <Field label={t("objectOf", { name: className })}>
        <PointerPicker className={className} value={id} onChange={setId} />
      </Field>
    </FormModal>
  );
}

export function SaveFilterDialog() {
  const inZenith = useAtomValue(settingsAtom) !== null;
  const t = texts.useText();
  const { filters, match } = useAtomValue(viewAtom);
  const saved = useAtomValue(savedFiltersAtom);
  const change = useSetAtom(savedFiltersAtom);
  const close = useSetAtom(dialogAtom);
  const [name, setName] = useState("");
  const clean = name.trim();
  const taken = saved.some((s) => s.shared && s.name === clean);
  return (
    <FormModal
      size="sm"
      title={t("saveFilterTitle")}
      description={t(inZenith ? "saveFilterHintShared" : "saveFilterHint")}
      action={t("saveFilter")}
      disabled={!clean || taken}
      onSubmit={() => {
        change((list) => [
          ...list.filter((f) => f.name !== clean),
          { id: list.find((f) => f.name === clean)?.id ?? crypto.randomUUID(), name: clean, filters, match },
        ]);
        close(null);
      }}
    >
      <Field label={t("name")} error={taken ? t("alreadyThere") : undefined}>
        <Input autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
    </FormModal>
  );
}
