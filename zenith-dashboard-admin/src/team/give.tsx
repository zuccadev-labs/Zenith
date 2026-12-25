/** Giving a role and taking it away, from the person and from the role. */
import { useAtomValue } from "jotai";
import { useState } from "react";
import { ConfirmDialog, Field, NativeSelect, useToast } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { type Person, saying, UserPicker } from "../customers/show";
import { known, texts } from "../i18n";
import { zenithAtom } from "../state";
import { useQuickTask } from "../ui/use-task";
import { nameOf, type Role, rolePath, rolesAtom, USERS } from "./data";
import { phrase, teamTexts } from "./texts";

/** "Administrator" for the roles that come with Zenith, and its own name for the rest. */
export function useRoleName(): (name: string) => string {
  const c = texts.useText();
  return (name) => known(c, "role", name);
}

/** What a role is for: ours for the ones that come with Zenith, in the language of the screen. */
export function useAbout(): (r: Role) => string {
  const t = teamTexts.useText();
  return (r) => (r.base ? phrase(t, "b", r.name) : null) ?? r.description;
}

/** Gives `role` to somebody, or a role to `person`: the one that is missing is asked for. */
export function GiveRole({ person, role, has = [], onClose, onDone }: {
  person?: Person;
  role?: string;
  /** The roles they already have. */
  has?: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const t = teamTexts.useText();
  const nameOfRole = useRoleName();
  const about = useAbout();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const roles = (useAtomValue(rolesAtom).data?.roles ?? []).filter((r) => r.manageable && !has.includes(r.name));
  const [who, setWho] = useState<Person | null>(person ?? null);
  const [what, setWhat] = useState(role ?? "");
  const [tried, setTried] = useState(false);
  const missing = t("requiredField");
  return (
    <Ask
      title={person ? t("giveRoleTo", { name: nameOf(person) }) : t("addToTitle", { role: nameOfRole(role!) })}
      hint={t("giveRoleHint")}
      action={t("giveRole")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!who || !what) return;
        await saying(zenith.call(rolePath(what, "/users"), { method: "POST", body: { userId: who.objectId } }), { 403: t("notYours") });
        toast({ title: t("given", { name: nameOf(who), role: nameOfRole(what) }), intent: "success" });
        onDone();
      }}
    >
      {person
        ? null
        : (
          <Field label={t("person")} required error={tried && !who ? missing : undefined}>
            <UserPicker from={USERS} value={who} onChange={setWho} />
          </Field>
        )}
      {role
        ? null
        : (
          <Field
            label={t("role")}
            hint={roles.filter((r) => r.name === what).map(about)[0] || undefined}
            required
            error={tried && !what ? missing : undefined}
          >
            <NativeSelect
              name="role"
              value={what}
              onChange={(e) => setWhat(e.target.value)}
              options={[
                { value: "", label: t(roles.length ? "chooseRole" : "noRoleToGive") },
                ...roles.map((r) => ({ value: r.name, label: nameOfRole(r.name) })),
              ]}
            />
          </Field>
        )}
    </Ask>
  );
}

export interface Leaving {
  person: Person;
  role: string;
}
/** Takes a role away once the person has said yes. `leaving` stays in the words while the window closes. */
export function useTakeRole(onDone: () => void) {
  const t = teamTexts.useText();
  const c = texts.useText();
  const nameOfRole = useRoleName();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  const words = leaving ? { name: nameOf(leaving.person), role: nameOfRole(leaving.role) } : { name: "", role: "" };
  const take = useQuickTask(async ({ person, role }: Leaving) => {
    await saying(
      zenith.call(rolePath(role, `/users/${encodeURIComponent(person.objectId)}`), { method: "DELETE" }),
      { 409: t("lastManager"), 403: t("notYours") },
    );
    toast({ title: t("taken", { name: nameOf(person), role: nameOfRole(role) }), intent: "success" });
    onDone();
  });
  return {
    ask: (what: Leaving) => {
      setLeaving(what);
      setOpen(true);
    },
    dialog: (
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        intent="danger"
        title={t("takeTitle", words)}
        description={t("takeHint")}
        confirmLabel={t("takeRole")}
        cancelLabel={c("cancel")}
        onConfirm={() => leaving && void take.start(leaving)}
      />
    ),
  };
}

/** Why a role cannot be changed by whoever looks. */
export const useWhyNot = () => {
  const t = teamTexts.useText();
  return (r: Role): string => t(r.name === "superadmin" ? "onlyServer" : "notYours");
};
