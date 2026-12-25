/** One workspace: who is in it and who has been invited. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Badge, Button, ConfirmDialog, Field, IconButton, Item, ItemGroup, Menu, NativeSelect, Pagination, useToast } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { type Person, saying, UserPicker } from "../customers/show";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { useLinks } from "../ui/links";
import { PAGE } from "../ui/list";
import { ListTable } from "../ui/ListTable";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useQuickTask } from "../ui/use-task";
import {
  type Invitation,
  invitationsAtom,
  invitationsPageAtom,
  mayAtom,
  type Member,
  membersAtom,
  membersPageAtom,
  nameIn,
  workspaceIdAtom,
  WORKSPACES,
  workspacesAtom,
} from "./data";
import { Someone } from "./show";
import { engageTexts } from "./texts";

const ROLES = ["admin", "member", "guest"] as const;
const STATES = ["active", "inactive", "suspended"] as const;
const TONES = { active: "success", inactive: "neutral", suspended: "warning" } as const;
const memberPath = (id: string) => `${WORKSPACES}/members/${encodeURIComponent(id)}`;

function Add({ workspace, onClose, onDone }: { workspace: string; onClose: () => void; onDone: () => void }) {
  const t = engageTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const [person, setPerson] = useState<Person | null>(null);
  const [role, setRole] = useState<string>("member");
  const [tried, setTried] = useState(false);
  return (
    <Ask
      title={t("addMemberTo", { name: workspace })}
      hint={t("addMemberHint")}
      action={t("add")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!person) return;
        await saying(
          zenith.call(`${WORKSPACES}/${encodeURIComponent(workspace)}/members`, { method: "POST", body: { userId: person.objectId, role } }),
          { 137: t("already") },
        );
        toast({ title: t("memberAdded", { name: person.username || person.email || "" }), intent: "success" });
        onDone();
      }}
    >
      <Field label={t("person")} required error={tried && !person ? t("required") : undefined}>
        <UserPicker from={`${WORKSPACES}/people`} value={person} onChange={setPerson} />
      </Field>
      <Field label={t("role")}>
        <NativeSelect name="role" value={role} onChange={(e) => setRole(e.target.value)} options={ROLES.map((r) => ({ value: r, label: t(`m_${r}`) }))} />
      </Field>
    </Ask>
  );
}

function Change({ member, name, onClose, onDone }: { member: Member; name: string; onClose: () => void; onDone: () => void }) {
  const t = engageTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const [role, setRole] = useState<string>(member.role);
  const [status, setStatus] = useState<string>(member.status);
  return (
    <Ask
      title={t("changeTitle", { name })}
      hint={t("changeHint")}
      action={t("save")}
      onClose={onClose}
      run={async () => {
        await saying(zenith.call(memberPath(member.objectId), { method: "PUT", body: { role, status } }), { 409: t("lastAdmin") });
        toast({ title: t("changed", { name }), intent: "success" });
        onDone();
      }}
    >
      <Field label={t("role")}>
        <NativeSelect name="role" value={role} onChange={(e) => setRole(e.target.value)} options={ROLES.map((r) => ({ value: r, label: t(`m_${r}`) }))} />
      </Field>
      <Field label={t("status")}>
        <NativeSelect name="status" value={status} onChange={(e) => setStatus(e.target.value)} options={STATES.map((s) => ({ value: s, label: t(`u_${s}`) }))} />
      </Field>
    </Ask>
  );
}

function Invitations() {
  const t = engageTexts.useText();
  const f = useFormat();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayAtom);
  const list = useAtomValue(invitationsAtom);
  const reload = useSetAtom(invitationsAtom);
  const page = useAtomValue(invitationsPageAtom);
  const setPage = useSetAtom(invitationsPageAtom);
  const withdraw = useQuickTask(async (i: Invitation) => {
    await zenith.call(`${WORKSPACES}/invitations/${encodeURIComponent(i.objectId)}`, { method: "DELETE" });
    toast({ title: t("invitationGone"), intent: "success" });
    if (page > 1 && list.data?.results.length === 1) setPage(page - 1);
    reload();
  });
  // Nobody waiting is not worth a line.
  if (list.data && !list.data.count) return null;
  const pages = Math.ceil((list.data?.count ?? 0) / PAGE);
  return (
    <section className="panel">
      <h2>{t("invitations")}</h2>
      <Loaded of={list} reload={reload} rows={2}>
        {({ results }) => (
          <ItemGroup divided aria-label={t("invitations")}>
            {results.map((i) => (
              <Item
                key={i.objectId}
                size="sm"
                title={i.email}
                description={t("expires", { role: t(`m_${i.role}`), date: f.day(i.expiresAt) })}
                actions={may.workspaces
                  ? <Button size="sm" aria-label={t("cancelInvitationOf", { email: i.email })} onClick={() => void withdraw.start(i)}>{t("cancelInvitation")}</Button>
                  : undefined}
              />
            ))}
          </ItemGroup>
        )}
      </Loaded>
      {pages > 1 ? <Pagination page={page} pageCount={pages} onPageChange={setPage} /> : null}
    </section>
  );
}

export default function WorkspacePage() {
  const t = engageTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const links = useLinks();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayAtom);
  const id = useAtomValue(workspaceIdAtom) ?? "";
  const list = useAtomValue(membersAtom);
  const reload = useSetAtom(membersAtom);
  const reloadAll = useSetAtom(workspacesAtom);
  const page = useAtomValue(membersPageAtom);
  const setPage = useSetAtom(membersPageAtom);
  const [adding, setAdding] = useState(false);
  const [changing, setChanging] = useState<Member | null>(null);
  const [leaving, setLeaving] = useState<Member | null>(null);
  const [asking, setAsking] = useState(false);
  const nameOf = (m: Member | null) => nameIn(list.data?.names, m?.user ?? null) || t("missingAccount");
  const done = () => {
    setAdding(false);
    setChanging(null);
    reload();
    reloadAll();
  };
  const remove = useQuickTask(async (m: Member) => {
    const name = nameOf(m);
    await saying(zenith.call(memberPath(m.objectId), { method: "DELETE" }), { 409: t("lastAdmin") });
    toast({ title: t("memberRemoved", { name }), intent: "success" });
    done();
  });
  return (
    <Screen
      wide
      title={id}
      above={<a className="z-link" {...links.to("workspaces")}>{c("workspaces")}</a>}
      actions={may.workspaces && list.data?.count ? <Button variant="primary" icon="user-plus" onClick={() => setAdding(true)}>{t("addMember")}</Button> : undefined}
    >
      <div className="stack">
        <ListTable
          list={list}
          reload={reload}
          page={page}
          onPage={setPage}
          caption={t("members")}
          rowKey={(m) => m.objectId}
          empty={<p className="quiet">{t("nobody")}</p>}
          columns={[
            { key: "who", header: t("person"), pinned: "start", render: (m) => <span className="book__name"><Someone of={m.user} names={list.data?.names} /></span> },
            { key: "role", header: t("role"), render: (m) => t(`m_${m.role}`) },
            { key: "status", header: t("status"), render: (m) => <Badge tone={TONES[m.status]}>{t(`u_${m.status}`)}</Badge> },
            { key: "since", header: t("since"), render: (m) => <span className="figure">{f.day(m.joinedAt)}</span> },
            ...(may.workspaces
              ? [{
                key: "do",
                header: <span className="z-sr-only">{t("actions")}</span>,
                align: "end" as const,
                render: (m: Member) => (
                  <Menu
                    label={t("actionsOf", { name: nameOf(m) })}
                    align="end"
                    trigger={<IconButton icon="ellipsis-horizontal" variant="ghost" label={t("actionsOf", { name: nameOf(m) })} />}
                    items={[
                      { id: "change", label: t("change"), icon: "pencil", onSelect: () => setChanging(m) },
                      {
                        id: "remove",
                        label: t("removeMember"),
                        icon: "trash",
                        danger: true,
                        onSelect: () => {
                          setLeaving(m);
                          setAsking(true);
                        },
                      },
                    ]}
                  />
                ),
              }]
              : []),
          ]}
        />
        <Invitations />
      </div>
      {adding ? <Add workspace={id} onClose={() => setAdding(false)} onDone={done} /> : null}
      {changing ? <Change member={changing} name={nameOf(changing)} onClose={() => setChanging(null)} onDone={done} /> : null}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        intent="danger"
        title={t("removeMemberTitle", { name: nameOf(leaving), workspace: id })}
        description={t("removeMemberHint")}
        confirmLabel={t("removeMember")}
        cancelLabel={c("cancel")}
        onConfirm={() => leaving && void remove.start(leaving)}
      />
    </Screen>
  );
}
