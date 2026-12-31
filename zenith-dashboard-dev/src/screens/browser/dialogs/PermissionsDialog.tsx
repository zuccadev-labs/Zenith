import { useAtomValue, useStore } from "jotai";
import { useMemo, useState } from "react";
import { Button, Checkbox, IconButton, Select, TabPanel, Tabs, useToast } from "@zuccadev-labs/zuix/zui";
import { CLP_OPERATIONS, type ClpOperation, type ClpRow, clpRows, SIGNED_IN, toClp } from "@core/parse/permissions";
import { useAction } from "@core/ui/use-action";
import { type TextKey, texts } from "../../../i18n";
import { dialogAtom, schemaAtom, schemasAtom, serverFeaturesAtom, zenithAtom } from "../../../state";
import { PrincipalPicker, principalLabel } from "../editors/PrincipalPicker";
import { FormModal } from "./FormModal";

const POINTER_RULES = ["readUserFields", "writeUserFields"] as const;

/** Class-level permissions: what each one may do with the class, and which fields they do not see. */
export function PermissionsDialog() {
  const t = texts.useText();
  const { toast } = useToast();
  const store = useStore();
  const zenith = useAtomValue(zenithAtom)!;
  const schema = useAtomValue(schemaAtom)!;
  const byPointer = useAtomValue(serverFeaturesAtom).schemas?.editPointerPermissions === true;
  const { className, fields, classLevelPermissions: clp } = schema;
  const [rows, setRows] = useState<ClpRow[]>(() => clpRows(clp));
  const [hidden, setHidden] = useState<Record<string, string[]>>(() => clp?.protectedFields ?? {});
  const [pointers, setPointers] = useState(() => ({
    readUserFields: list(clp?.readUserFields),
    writeUserFields: list(clp?.writeUserFields),
  }));
  const [adding, setAdding] = useState(false);
  const userFields = useMemo(
    () => Object.keys(fields).filter((n) => fields[n]!.targetClass === "_User" && fields[n]!.type === "Pointer"),
    [fields],
  );
  const save = useAction(async () => {
    await zenith.setPermissions(className, { ...toClp(rows, hidden, clpRows(clp)), ...(byPointer ? pointers : {}) });
    store.set(schemasAtom);
    toast({ title: t("permissionsSaved"), intent: "success" });
    store.set(dialogAtom, null);
  });
  const everyone = rows.find((r) => r.who === "*")?.allow;
  const toggle = (who: string, op: ClpOperation, on: boolean) =>
    setRows(rows.map((r) => {
      if (r.who !== who) return r;
      const allow = new Set(r.allow);
      if (on) allow.add(op);
      else allow.delete(op);
      return { who, allow };
    }));

  const names = Object.keys(fields).filter((n) => n !== "objectId");
  const audiences = [
    "*",
    "authenticated",
    ...userFields.map((n) => `userField:${n}`),
    ...rows.map((r) => r.who).filter((w) => w !== "*" && w !== SIGNED_IN),
  ];
  const shown = [...new Set([...Object.keys(hidden), ...audiences])];

  return (
    <FormModal
      size="lg"
      title={t("permissionsOf", { name: className })}
      action={t("saveChanges")}
      busy={save.busy}
      error={save.error}
      onSubmit={() => void save.start()}
    >
      <Tabs
        variant="underline"
        label={t("permissions")}
        items={[
          { value: "operations", label: t("operations") },
          { value: "fields", label: t("protectedFields") },
          ...(byPointer ? [{ value: "pointers", label: t("pointerPermissions") }] : []),
        ]}
      >
        <TabPanel value="operations">
          <p className="muted">{t("operationsHint")}</p>
          <div className="matrix-wrap" role="region" tabIndex={0} aria-label={t("operations")}>
            <table className="matrix">
              <thead>
                <tr>
                  <th scope="col">{t("who")}</th>
                  {CLP_OPERATIONS.map((op) => <th scope="col" key={op}>{t(`op_${op}` as TextKey)}</th>)}
                  <th><span className="sr-only">{t("remove")}</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const name = principalLabel(r.who, t);
                  return (
                    <tr key={r.who}>
                      <th scope="row">{name}</th>
                      {CLP_OPERATIONS.map((op) => {
                        // What everyone may do, each one may do.
                        const implied = r.who !== "*" && !!everyone?.has(op);
                        return (
                          <td key={op}>
                            <Checkbox
                              aria-label={`${name}: ${t(`op_${op}` as TextKey)}`}
                              checked={implied || r.allow.has(op)}
                              disabled={implied}
                              onCheckedChange={(on) => toggle(r.who, op, on === true)}
                            />
                          </td>
                        );
                      })}
                      <td>
                        {r.who === "*" || r.who === SIGNED_IN ? null : (
                          <IconButton
                            size="sm"
                            icon="x-mark"
                            label={t("removeWho", { name })}
                            onClick={() => setRows(rows.filter((x) => x.who !== r.who))}
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {adding
            ? (
              <PrincipalPicker
                taken={rows.map((r) => r.who)}
                onCancel={() => setAdding(false)}
                onPick={(who) => {
                  setRows([...rows, { who, allow: new Set() }]);
                  setAdding(false);
                }}
              />
            )
            : <Button size="sm" variant="ghost" icon="plus" onClick={() => setAdding(true)}>{t("addWho")}</Button>}
        </TabPanel>
        <TabPanel value="fields">
          <p className="muted">{t("protectedHint")}</p>
          <div className="protected">
            {shown.map((who) => (
              <div className="protected__row" key={who}>
                <span>{principalLabel(who, t)}</span>
                <Select
                  multiple
                  searchable
                  aria-label={t("hiddenFor", { name: principalLabel(who, t) })}
                  placeholder={who in hidden ? t("seesAll") : t("noRule")}
                  value={hidden[who] ?? []}
                  options={names.map((n) => ({ value: n, label: n }))}
                  onValueChange={(next: string[]) => setHidden({ ...hidden, [who]: next })}
                />
                {who in hidden
                  ? (
                    <IconButton
                      size="sm"
                      icon="x-mark"
                      label={t("removeRule", { name: principalLabel(who, t) })}
                      onClick={() => {
                        const { [who]: _gone, ...rest } = hidden;
                        setHidden(rest);
                      }}
                    />
                  )
                  : <span />}
              </div>
            ))}
          </div>
        </TabPanel>
        {byPointer
          ? (
            <TabPanel value="pointers">
              <p className="muted">{t("pointerHint")}</p>
              <div className="protected">
                {POINTER_RULES.map((rule) => (
                  <div className="protected__row" key={rule}>
                    <span>{t(rule === "readUserFields" ? "read" : "write")}</span>
                    <Select
                      multiple
                      aria-label={t(rule === "readUserFields" ? "read" : "write")}
                      placeholder={t("choose")}
                      value={pointers[rule]}
                      options={userFields.map((n) => ({ value: n, label: n }))}
                      onValueChange={(next: string[]) => setPointers({ ...pointers, [rule]: next })}
                    />
                    <span />
                  </div>
                ))}
              </div>
            </TabPanel>
          )
          : null}
      </Tabs>
    </FormModal>
  );
}

const list = (value: unknown): string[] => Array.isArray(value) ? value.filter((x) => typeof x === "string") : [];
