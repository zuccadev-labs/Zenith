/** Adding a person, and blocking or deleting their account. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Badge, Button, ConfirmDialog, Field, Input, useToast } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { saying } from "../customers/show";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { covers } from "../permissions";
import { meAtom, permissionsAtom, zenithAtom } from "../state";
import { useLinks } from "../ui/links";
import { useQuickTask } from "../ui/use-task";
import {
  type Account,
  type AccountState,
  goodEmail,
  mayAtom,
  nameOf,
  peopleAtom,
  personAccountAtom,
  personRolesAtom,
  personSessionsAtom,
  userPath,
  USERS,
} from "./data";
import { teamTexts } from "./texts";

export function NewPerson({ onClose }: { onClose: () => void }) {
  const t = teamTexts.useText();
  const { toast } = useToast();
  const links = useLinks();
  const zenith = useAtomValue(zenithAtom)!;
  const reload = useSetAtom(peopleAtom);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [tried, setTried] = useState(false);
  const good = goodEmail(email);
  return (
    <Ask
      title={t("newPerson")}
      hint={t("newPersonHint")}
      action={t("newPerson")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!good) return;
        const made = await saying(
          zenith.call<{ objectId: string; invited: boolean }>(USERS, {
            method: "POST",
            body: { email: email.trim(), ...(name.trim() ? { username: name.trim() } : {}) },
          }),
          { 202: t("takenName"), 203: t("takenEmail"), 501: t("noMails") },
        );
        toast(made.invited
          ? { title: t("personAdded", { email: email.trim() }), intent: "success" }
          : { title: t("addedNoMail"), description: t("addedNoMailHint"), intent: "warning" });
        reload();
        links.go(`people/${encodeURIComponent(made.objectId)}`);
      }}
    >
      <Field label={t("email")} hint={t("emailHint")} required error={tried && !good ? t(email.trim() ? "badEmail" : "requiredField") : undefined}>
        <Input name="email" type="email" maxLength={254} autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label={t("userName")} hint={t("userNameHint")}>
        <Input name="username" maxLength={64} autoComplete="off" autoCapitalize="none" spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
    </Ask>
  );
}

/** Its name has to be written: there is no way back. */
function Delete({ person, state, onClose }: { person: Account; state: AccountState; onClose: () => void }) {
  const t = teamTexts.useText();
  const { toast } = useToast();
  const links = useLinks();
  const zenith = useAtomValue(zenithAtom)!;
  const reload = useSetAtom(peopleAtom);
  const [typed, setTyped] = useState("");
  const [tried, setTried] = useState(false);
  const name = nameOf(person);
  const same = typed.trim() === name;
  const elsewhere = state.provider && state.provider !== "local" ? ` ${t("deleteElsewhere", { provider: state.provider })}` : "";
  return (
    <Ask
      title={t("deletePersonTitle", { name })}
      hint={t("deletePersonHint") + elsewhere}
      action={t("deletePerson")}
      danger
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!same) return;
        await saying(zenith.call(userPath(person.objectId), { method: "DELETE" }), { 119: t("notAccount") });
        toast({ title: t("personDeleted", { name }), intent: "success" });
        reload();
        links.go("people", true);
      }}
    >
      <Field label={t("deleteConfirm", { name })} required error={tried && !same ? t("deleteWrong") : undefined}>
        <Input name="confirm" autoComplete="off" autoCapitalize="none" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
      </Field>
    </Ask>
  );
}

export function AccountOf({ person }: { person: Account }) {
  const t = teamTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayAtom);
  const held = useAtomValue(permissionsAtom);
  const theirs = useAtomValue(personRolesAtom).data?.permissions;
  const self = useAtomValue(meAtom)?.userId === person.objectId;
  const state = useAtomValue(personAccountAtom).data;
  const reload = useSetAtom(personAccountAtom);
  const reloadSessions = useSetAtom(personSessionsAtom);
  const [asking, setAsking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const name = nameOf(person);
  const change = useQuickTask(async (disabled: boolean) => {
    await saying(zenith.call(userPath(person.objectId, "/account"), { method: "PUT", body: { disabled } }), { 119: t("notAccount") });
    toast({ title: t(disabled ? "isBlocked" : "isOpen", { name }), intent: "success" });
    reload();
    reloadSessions();
  });
  const invite = useQuickTask(async () => {
    await saying(zenith.call(userPath(person.objectId, "/invite"), { method: "POST" }), { 429: t("inviteSoon"), 501: t("noMails") });
    toast({ title: t("invitedAgain", { email: person.email ?? name }), intent: "success" });
  });
  if (!state) return null;
  // Zenith does not let anyone do it to whoever may do more. Unknown, it is Zenith that says.
  const above = !!theirs?.some((p) => !covers(held, p));
  const mine = may.accounts && !above && !self;
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>{t("state")}</h2>
        <Badge tone={state.disabled ? "danger" : "success"}>{t(state.disabled ? "blocked" : "open")}</Badge>
      </div>
      {state.verifyBy && !state.disabled ? <p className="quiet">{t("confirmBy", { day: f.day(state.verifyBy) })}</p> : null}
      {may.accounts && above && !self ? <p className="quiet">{t("notAccount")}</p> : null}
      {mine
        ? (
          <div className="dash-row">
            {!state.emailVerified && !state.disabled
              ? <Button size="sm" loading={invite.busy} onClick={() => void invite.start()}>{t("inviteAgain")}</Button>
              : null}
            <Button size="sm" loading={change.busy} onClick={() => state.disabled ? void change.start(false) : setAsking(true)}>
              {t(state.disabled ? "unblock" : "block")}
            </Button>
            <Button size="sm" onClick={() => setDeleting(true)}>{t("deletePerson")}</Button>
          </div>
        )
        : null}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        intent="danger"
        title={t("blockTitle", { name })}
        description={t("blockHint")}
        confirmLabel={t("block")}
        cancelLabel={c("cancel")}
        onConfirm={() => void change.start(true)}
      />
      {deleting ? <Delete person={person} state={state} onClose={() => setDeleting(false)} /> : null}
    </section>
  );
}
