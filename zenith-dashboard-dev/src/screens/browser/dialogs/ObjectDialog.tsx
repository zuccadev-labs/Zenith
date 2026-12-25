import { useAtomValue, useSetAtom, useStore } from "jotai";
import { type FormEvent, useId, useMemo, useState } from "react";
import { Alert, Badge, Button, ConfirmDialog, Drawer, Input, PasswordInput, useToast } from "@zuccadev-labs/zuix/zui";
import { type ParseObject, SERVER_FIELDS } from "@core/parse/types";
import { localeAtom } from "@core/state/preferences";
import { useAction } from "@core/ui/use-action";
import { texts } from "../../../i18n";
import { canWriteAtom, countsAtom, type Dialog, dialogAtom, reloadRowsAtom, rowsAtom, schemaAtom, zenithAtom } from "../../../state";
import { AppLink } from "../../../ui/AppLink";
import { classPath, useSlug } from "../../../ui/navigation";
import { typeLabel } from "../Cell";
import { type Draft, ValueEditor } from "../editors/ValueEditor";
import { update } from "../Grid";

type Props = { dialog: Extract<Dialog, { kind: "object" }> };

/** One whole object: to add, edit or clone it. */
export function ObjectDialog({ dialog }: Props) {
  const t = texts.useText();
  const { toast } = useToast();
  const store = useStore();
  const id = useId();
  const slug = useSlug();
  const locale = useAtomValue(localeAtom);
  const close = useSetAtom(dialogAtom);
  const { fields } = useAtomValue(schemaAtom)!;
  const zenith = useAtomValue(zenithAtom)!;
  const canWrite = useAtomValue(canWriteAtom);
  const { className, mode } = dialog;
  const row: ParseObject | undefined = mode === "add" ? undefined : dialog.row;
  const account = className === "_User" && mode !== "edit";

  const start = useMemo(() => {
    const values: Record<string, unknown> = {};
    for (const [name, field] of Object.entries(fields)) {
      if (SERVER_FIELDS.has(name) || field.type === "Relation") continue;
      const value = row ? row[name] : field.defaultValue;
      if (value !== undefined && value !== null && !(account && ACCOUNT.has(name))) values[name] = value;
    }
    return values;
  }, [fields, row, account]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [credentials, setCredentials] = useState({ username: "", email: "", password: "" });
  const [leaving, setLeaving] = useState(false);
  const dirty = Object.keys(drafts).length > 0 || Object.values(credentials).some(Boolean);
  const names = Object.keys(fields).filter((n) => !SERVER_FIELDS.has(n) && n !== "ACL" && !(account && ACCOUNT.has(n)));
  const missing = (name: string) => {
    const value = name in drafts ? drafts[name]!.value : start[name];
    return !!fields[name]!.required && (value === undefined || value === null || value === "");
  };

  const save = useAction(async () => {
    const changes: Record<string, unknown> = mode === "edit" ? {} : { ...start };
    for (const [name, draft] of Object.entries(drafts)) {
      if (draft.value !== undefined) changes[name] = draft.value;
      else if (mode === "edit" && row![name] !== undefined) changes[name] = { __op: "Delete" };
      else delete changes[name];
    }
    if (mode === "edit") {
      if (Object.keys(changes).length) store.set(rowsAtom, await update(zenith, className, row!, changes));
    } else {
      if (account) {
        const objectId = await zenith.createUser(credentials);
        if (Object.keys(changes).length) await zenith.update(className, objectId, changes);
      } else await zenith.create(className, changes);
      store.set(reloadRowsAtom);
      store.set(countsAtom);
    }
    toast({ title: t(mode === "edit" ? "rowSaved" : "rowAdded"), intent: "success" });
    close(null);
  });
  const [tried, setTried] = useState(false);
  const problems = Object.values(drafts).some((d) => d.problem) || names.some(missing);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!problems) void save.start();
    else document.querySelector<HTMLElement>(`#${CSS.escape(id)} [aria-invalid="true"], #${CSS.escape(id)} [data-missing] :is(input, textarea, button)`)?.focus();
  };
  const leave = () => (dirty && canWrite ? setLeaving(true) : close(null));
  const title = mode === "add" ? t("addTo", { name: className }) : mode === "clone" ? t("cloneTitle", { name: className }) : className;
  return (
    <>
      <Drawer
        open
        size="lg"
        onOpenChange={(open) => !open && leave()}
        title={<span translate="no">{title}</span>}
        description={mode === "edit" ? <code translate="no">{row!.objectId}</code> : undefined}
        footer={canWrite
          ? (
            <>
              <Button onClick={leave}>{t("cancel")}</Button>
              <Button type="submit" form={id} variant="primary" loading={save.busy}>{t(mode === "edit" ? "saveChanges" : "addRow")}</Button>
            </>
          )
          : <Button onClick={() => close(null)}>{t("close")}</Button>}
      >
        <form id={id} className="object" onSubmit={submit} noValidate={!account}>
          {save.error ? <Alert tone="danger" role="alert">{save.error}</Alert> : null}
          {mode === "edit"
            ? (
              <p className="muted">
                {t("dates", {
                  created: when(row!.createdAt, locale),
                  updated: when(row!.updatedAt, locale),
                })}
              </p>
            )
            : null}
          {account
            ? (
              <fieldset className="object__account">
                <legend>{t("account")}</legend>
                <label>
                  {t("username")}
                  <Input required autoComplete="off" spellCheck={false} value={credentials.username} onChange={(e) => setCredentials({ ...credentials, username: e.target.value })} />
                </label>
                <label>
                  {t("email")}
                  <Input required type="email" autoComplete="off" spellCheck={false} value={credentials.email} onChange={(e) => setCredentials({ ...credentials, email: e.target.value })} />
                </label>
                <label>
                  {t("password")}
                  <PasswordInput required autoComplete="new-password" strength value={credentials.password} onChange={(e) => setCredentials({ ...credentials, password: e.target.value })} />
                </label>
              </fieldset>
            )
            : null}
          <fieldset className="object__fields" disabled={!canWrite}>
            <legend className="sr-only">{t("fields")}</legend>
            {[...names, ...(fields.ACL && !account ? ["ACL"] : [])].map((name) => {
              const field = fields[name]!;
              const control = `${id}-${name}`;
              const absent = tried && missing(name);
              return (
                <div key={name} className="object__field" data-missing={absent ? "" : undefined}>
                  <label htmlFor={control}>
                    <span translate="no">{name === "ACL" ? t("objectPermissions") : name}</span>
                    <span className="object__type">{name === "ACL" ? null : typeLabel(field, t)}</span>
                    {field.required ? <Badge size="sm">{t("required")}</Badge> : null}
                  </label>
                  {field.type === "Relation"
                    ? row && mode === "edit"
                      ? (
                        <AppLink
                          to={classPath(slug, field.targetClass ?? "", { relation: { className, objectId: row.objectId, key: name } })}
                          onClick={() => close(null)}
                        >
                          {t("viewRelation")}
                        </AppLink>
                      )
                      : <p className="muted">{t("relationAfter")}</p>
                    : (
                      <ValueEditor
                        id={control}
                        label={name}
                        field={field}
                        value={name in drafts ? drafts[name]!.value ?? undefined : start[name]}
                        onChange={(draft) => setDrafts((d) => ({ ...d, [name]: draft }))}
                      />
                    )}
                  {absent ? <p className="picker__error" role="alert">{t("fieldRequired")}</p> : null}
                </div>
              );
            })}
          </fieldset>
        </form>
      </Drawer>
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        title={t("discardTitle")}
        description={t("discardHint")}
        confirmLabel={t("discard")}
        cancelLabel={t("keepEditing")}
        intent="danger"
        onConfirm={() => close(null)}
      />
    </>
  );
}

/** Fields of `_User` that belong to the account: they are written by signing the user up. */
const ACCOUNT: ReadonlySet<string> = new Set(["username", "email", "emailVerified", "authData", "password"]);

const when = (iso: string | undefined, locale: string): string =>
  iso ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso)) : "–";
