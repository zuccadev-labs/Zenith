import { useAtomValue, useStore } from "jotai";
import { useState } from "react";
import { Badge, Field, IconButton, Input, Select, useToast } from "@zuccadev-labs/zuix/zui";
import { useAction } from "@core/ui/use-action";
import { texts } from "../../../i18n";
import { indexesAtom, schemaAtom, schemasAtom, zenithAtom } from "../../../state";
import { Loaded } from "../../../ui/Page";
import { FormModal } from "./FormModal";

const KINDS = ["1", "-1", "text", "2dsphere"] as const;
type Kind = typeof KINDS[number];
const SUFFIX: Record<Kind, string> = { "1": "asc", "-1": "desc", text: "text", "2dsphere": "geo" };
/** As Zenith: these names, and `_id_` is the database's own. */
const NAME = /^[A-Za-z0-9_]{1,64}$/;

/** The indexes a class has, and one more. */
export function IndexesDialog() {
  const t = texts.useText();
  const { toast } = useToast();
  const store = useStore();
  const zenith = useAtomValue(zenithAtom)!;
  const { className, fields } = useAtomValue(schemaAtom)!;
  const indexes = useAtomValue(indexesAtom);
  const [chosen, setChosen] = useState<string[]>([]);
  const [kind, setKind] = useState<Kind>("1");
  const [name, setName] = useState("");
  const clean = name.trim() || (chosen.length ? `${chosen.join("_").slice(0, 59)}_${SUFFIX[kind]}` : "");
  const problem = clean && (!NAME.test(clean) || clean === "_id_")
    ? t("indexNameRules")
    : indexes.data?.some((i) => i.name === clean)
    ? t("alreadyThere")
    : undefined;
  const save = useAction(async (change: Record<string, Record<string, unknown>>, done: string) => {
    await zenith.editIndexes(className, change);
    store.set(schemasAtom);
    store.set(indexesAtom);
    toast({ title: done, intent: "success" });
    setChosen([]);
    setName("");
  });
  const usable = Object.keys(fields).filter((n) =>
    kind === "2dsphere" ? fields[n]!.type === "GeoPoint" : kind === "text" ? fields[n]!.type === "String" : fields[n]!.type !== "Relation"
  );
  return (
    <FormModal
      size="lg"
      title={t("indexesOf", { name: className })}
      action={t("addIndex")}
      busy={save.busy}
      error={save.error}
      disabled={!chosen.length || chosen.length > 8 || !!problem}
      onSubmit={() =>
        void save.start({ [clean]: Object.fromEntries(chosen.map((f) => [f, Number(kind) || kind])) }, t("indexAdded", { name: clean }))}
    >
      <Loaded of={indexes} reload={() => store.set(indexesAtom)}>
        {(rows) =>
          rows.length
            ? (
              <ul className="fields">
                {rows.map((i) => (
                  <li key={i.name}>
                    <span className="fields__name" translate="no">{i.name}</span>
                    <span className="object__type" translate="no">
                      {Object.entries(i.fields).map(([f, k]) => k === 1 ? f : `${f} ${k === -1 ? "\u2193" : k}`).join(", ")}
                    </span>
                    {i.unique ? <Badge size="sm">{t("indexUnique")}</Badge> : null}
                    {i.expireAfterSeconds === undefined ? null : <Badge size="sm">{t("indexExpires", { seconds: i.expireAfterSeconds })}</Badge>}
                    {i.missing ? <Badge size="sm" tone="danger">{t("indexMissing")}</Badge> : null}
                    <span className="grow" />
                    {i.declared
                      ? (
                        <IconButton
                          size="sm"
                          icon="trash"
                          label={t("deleteIndex", { name: i.name })}
                          disabled={save.busy}
                          onClick={() => void save.start({ [i.name]: { __op: "Delete" } }, t("indexDeleted", { name: i.name }))}
                        />
                      )
                      : <span className="object__type">{t("indexOfServer")}</span>}
                  </li>
                ))}
              </ul>
            )
            : <p className="muted">{t("noIndexes")}</p>}
      </Loaded>
      <fieldset className="fields__new">
        <legend>{t("newIndex")}</legend>
        <Field label={t("type")}>
          <Select
            value={kind}
            options={KINDS.map((value) => ({ value, label: t(`index_${value === "-1" ? "down" : value === "1" ? "up" : value}`) }))}
            onValueChange={(next) => {
              setKind(next as Kind);
              setChosen([]);
            }}
          />
        </Field>
        <Field label={t("fields")} hint={t("indexFieldsHint")}>
          <Select
            multiple
            searchable
            maxSelected={8}
            placeholder={t("choose")}
            value={chosen}
            options={usable.map((n) => ({ value: n, label: n }))}
            onValueChange={(next: string[]) => setChosen(next)}
          />
        </Field>
        <Field label={t("name")} error={problem}>
          <Input mono spellCheck={false} autoCapitalize="none" placeholder={clean} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
      </fieldset>
    </FormModal>
  );
}
