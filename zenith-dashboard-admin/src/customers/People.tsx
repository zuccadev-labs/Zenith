/** Who belongs to a customer, and who has been invited. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Button, Combobox, ConfirmDialog, Field, IconButton, Input, Item, ItemGroup, Menu, useToast } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { useFormat } from "../format";
import type { Resource } from "@core/state/resource";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import type { Page } from "../ui/list";
import { ListTable } from "../ui/ListTable";
import { Loaded } from "../ui/Loaded";
import { useQuickTask } from "../ui/use-task";
import {
  allowsAtom,
  type Customer,
  customerPath,
  goodRole,
  type Invitation,
  invitationsAtom,
  type Member,
  membersAtom,
  membersPageAtom,
} from "./data";
import { type Person, saying, UserPicker } from "./show";
import { type CustomerText, customerTexts, wordOf } from "./texts";

const ROLES = ["member", "admin", "owner"];
const nameOfMember = (t: CustomerText, m: Member): string => m.username || m.email || t("missingAccount");

function RoleField({ value, onChange, error }: { value: string; onChange: (role: string) => void; error?: string }) {
  const t = customerTexts.useText();
  const all = ROLES.includes(value) || !value ? ROLES : [value, ...ROLES];
  return (
    <Field label={t("role")} hint={t("roleHint")} required error={error}>
      <Combobox
        value={value || null}
        options={all.map((r) => ({ value: r, label: wordOf(t, "role", r) }))}
        onValueChange={(role) => onChange(role?.trim() ?? "")}
        allowCustomValue
      />
    </Field>
  );
}
/** The role, and what is wrong with it once the person has tried to go on. */
function useRole(start: string) {
  const t = customerTexts.useText();
  const [role, setRole] = useState(start);
  const [tried, setTried] = useState(false);
  const good = goodRole(role);
  return {
    role,
    check: () => (setTried(true), good),
    field: <RoleField value={role} onChange={setRole} error={tried && !good ? t(role ? "badAddress" : "requiredField") : undefined} />,
  };
}

interface Asked {
  customer: Customer;
  onClose: () => void;
  onDone: () => void;
}

function Invite({ customer, onClose, onDone }: Asked) {
  const t = customerTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const [email, setEmail] = useState("");
  const [tried, setTried] = useState(false);
  const { role, check, field } = useRole("member");
  const good = /^[^\s@]+@[^\s@]+$/.test(email.trim());
  return (
    <Ask
      title={t("invite")}
      hint={t("inviteHint")}
      action={t("invite")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!check() || !good) return;
        await saying(
          zenith.call(customerPath(customer.tenantId, "/invitations"), { method: "POST", body: { email: email.trim(), role } }),
          { 429: t("inviteFull") },
        );
        toast({ title: t("invited", { email: email.trim() }), intent: "success" });
        onDone();
      }}
    >
      <Field label={t("email")} required error={tried && !good ? t(email.trim() ? "badEmail" : "requiredField") : undefined}>
        <Input
          name="email"
          type="email"
          maxLength={254}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </Field>
      {field}
    </Ask>
  );
}

function Add({ customer, onClose, onDone }: Asked) {
  const t = customerTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const [person, setPerson] = useState<Person | null>(null);
  const [tried, setTried] = useState(false);
  const { role, check, field } = useRole("member");
  return (
    <Ask
      title={t("addPerson")}
      hint={t("addPersonHint")}
      action={t("add")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!check() || !person) return;
        await zenith.call(customerPath(customer.tenantId, "/members"), { method: "POST", body: { userId: person.objectId, role } });
        toast({ title: t("added", { name: person.username || person.email || "" }), intent: "success" });
        onDone();
      }}
    >
      <Field label={t("person")} required error={tried && !person ? t("requiredField") : undefined}>
        <UserPicker from="/admin/users" value={person} onChange={setPerson} />
      </Field>
      {field}
    </Ask>
  );
}

function ChangeRole({ customer, member, onClose, onDone }: Asked & { member: Member }) {
  const t = customerTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const name = nameOfMember(t, member);
  const { role, check, field } = useRole(member.role);
  return (
    <Ask
      title={t("changeRoleOf", { name })}
      hint={t("changeRoleHint")}
      action={t("save")}
      onClose={onClose}
      run={async () => {
        if (!check()) return;
        await saying(
          zenith.call(customerPath(customer.tenantId, `/members/${encodeURIComponent(member.userId)}`), { method: "PUT", body: { role } }),
          { 409: t("lastOwner") },
        );
        toast({ title: t("roleChanged", { name }), intent: "success" });
        onDone();
      }}
    >
      {field}
    </Ask>
  );
}

export function Members({ customer }: { customer: Customer }) {
  const t = customerTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const allows = useAtomValue(allowsAtom);
  const list = useAtomValue(membersAtom);
  const reload = useSetAtom(membersAtom);
  const reloadInvitations = useSetAtom(invitationsAtom);
  const page = useAtomValue(membersPageAtom);
  const setPage = useSetAtom(membersPageAtom);
  const [doing, setDoing] = useState<"invite" | "add" | { change: Member } | null>(null);
  const [leaving, setLeaving] = useState<Member | null>(null);
  const [leaver, setLeaver] = useState("");
  const close = () => setDoing(null);
  const done = () => {
    close();
    reload();
    reloadInvitations();
  };
  const remove = useQuickTask(async (m: Member) => {
    await zenith.call(customerPath(customer.tenantId, `/members/${encodeURIComponent(m.userId)}`), { method: "DELETE" });
    toast({ title: t("memberRemoved", { name: nameOfMember(t, m) }), intent: "success" });
    reload();
  });
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>{t("members")}</h2>
        {allows.customers
          ? (
            <div className="dash-row">
              {allows.users ? <Button size="sm" onClick={() => setDoing("add")}>{t("addPerson")}</Button> : null}
              <Button size="sm" icon="envelope" onClick={() => setDoing("invite")}>{t("invite")}</Button>
            </div>
          )
          : null}
      </div>
      <ListTable
        list={list as Resource<Page<Member>>}
        reload={reload}
        rows={3}
        page={page}
        onPage={setPage}
        caption={t("members")}
        rowKey={(m) => m.userId}
        empty={<p className="quiet">{t("noMembers")}</p>}
        columns={[
          {
            key: "person",
            header: t("person"),
            pinned: "start",
            render: (m) => (
              <span className="book__name">
                {m.missing ? <span className="quiet">{t("missingAccount")}</span> : m.username || m.email}
                {m.username && m.email ? <span className="quiet under">{m.email}</span> : null}
              </span>
            ),
          },
          { key: "role", header: t("role"), render: (m) => wordOf(t, "role", m.role) },
          ...(allows.customers
            ? [{
              key: "actions",
              header: <span className="z-sr-only">{t("actions")}</span>,
              align: "end" as const,
              render: (m: Member) => {
                const name = nameOfMember(t, m);
                return (
                  <Menu
                    label={t("actionsOf", { name })}
                    align="end"
                    trigger={<IconButton icon="ellipsis-horizontal" variant="ghost" label={t("actionsOf", { name })} />}
                    items={[
                      { id: "role", label: t("changeRole"), icon: "pencil", onSelect: () => setDoing({ change: m }) },
                      {
                        id: "remove",
                        label: t("removeMember"),
                        icon: "trash",
                        danger: true,
                        onSelect: () => {
                          setLeaver(name);
                          setLeaving(m);
                        },
                      },
                    ]}
                  />
                );
              },
            }]
            : []),
        ]}
      />
      {doing === "invite" ? <Invite customer={customer} onClose={close} onDone={done} /> : null}
      {doing === "add" ? <Add customer={customer} onClose={close} onDone={done} /> : null}
      {doing && typeof doing === "object" ? <ChangeRole customer={customer} member={doing.change} onClose={close} onDone={done} /> : null}
      <ConfirmDialog
        open={!!leaving}
        onOpenChange={(o) => o || setLeaving(null)}
        intent="danger"
        title={t("removeMemberTitle", { name: leaver, customer: customer.name })}
        description={t("removeMemberHint")}
        confirmLabel={t("removeMember")}
        cancelLabel={c("cancel")}
        onConfirm={() => leaving && void remove.start(leaving)}
      />
      <Invitations customer={customer} f={f} />
    </section>
  );
}

function Invitations({ customer, f }: { customer: Customer; f: ReturnType<typeof useFormat> }) {
  const t = customerTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const allows = useAtomValue(allowsAtom);
  const list = useAtomValue(invitationsAtom);
  const reload = useSetAtom(invitationsAtom);
  const withdraw = useQuickTask(async (i: Invitation) => {
    await zenith.call(customerPath(customer.tenantId, `/invitations/${encodeURIComponent(i.invitationId)}`), { method: "DELETE" });
    toast({ title: t("withdrawn"), intent: "success" });
    reload();
  });
  // Nobody waiting is not worth a line.
  if (list.data && !list.data.length) return null;
  return (
    <>
      <h3 className="panel__sub">{t("invitations")}</h3>
      <Loaded of={list} reload={reload} rows={2}>
        {(all) => (
          <ItemGroup divided aria-label={t("invitations")}>
            {all!.map((i) => (
              <Item
                key={i.invitationId}
                size="sm"
                title={i.email}
                description={`${wordOf(t, "role", i.role)}. ${t("expiresOn", { date: f.day(i.expiresAt) })}`}
                actions={allows.customers
                  ? <Button size="sm" aria-label={t("withdrawOf", { email: i.email })} onClick={() => void withdraw.start(i)}>{t("withdraw")}</Button>
                  : undefined}
              />
            ))}
          </ItemGroup>
        )}
      </Loaded>
    </>
  );
}
