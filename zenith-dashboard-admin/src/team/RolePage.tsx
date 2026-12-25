/** A role: what it allows and who has it. */
import { useAtomValue, useSetAtom } from "jotai";
import { type FormEvent, useState } from "react";
import { Alert, Badge, Button, ConfirmDialog, EmptyState, Field, IconButton, Input, useToast } from "@zuccadev-labs/zuix/zui";
import { saying } from "../customers/show";
import { texts } from "../i18n";
import { can } from "../permissions";
import { permissionsAtom, zenithAtom } from "../state";
import { useLinks } from "../ui/links";
import { ListTable } from "../ui/ListTable";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useQuickTask, useTask } from "../ui/use-task";
import { holdersAtom, holdersPageAtom, mayAtom, nameOf, type Permission, type Role, roleAtom, rolePath, rolesAtom } from "./data";
import { GiveRole, useAbout, useRoleName, useTakeRole, useWhyNot } from "./give";
import { Permissions } from "./Permissions";
import { phrase, teamTexts } from "./texts";

function Allows({ role, catalogue }: { role: Role; catalogue: Permission[] }) {
  const t = teamTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const held = useAtomValue(permissionsAtom);
  const reload = useSetAtom(rolesAtom);
  const [value, setValue] = useState(role.permissions);
  const purpose = useAbout()(role);
  const [about, setAbout] = useState(role.description);
  const locked = !role.manageable;
  const save = useTask(async () => {
    await saying(
      zenith.call(rolePath(role.name), { method: "PUT", body: { permissions: value, ...(role.base ? {} : { description: about.trim() }) } }),
      { 409: t("lastManager"), 403: t("notYours") },
    );
    toast({ title: t("saved"), intent: "success" });
    reload();
  });
  const inherited = catalogue.filter((p) => can(role.effective, p.name) && !can(role.permissions, p.name));
  if (role.permissions.includes("*")) return <p>{t("everythingRole")}</p>;
  return (
    <form
      className="stack"
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void save.start();
      }}
    >
      {save.error ? <Alert tone="danger" role="alert">{save.error}</Alert> : null}
      {locked || role.base ? (purpose ? <p>{purpose}</p> : null) : (
        <Field label={t("about")}>
          <Input name="about" maxLength={300} autoComplete="off" value={about} onChange={(e) => setAbout(e.target.value)} />
        </Field>
      )}
      <Permissions catalogue={catalogue} value={value} held={held} locked={locked} onChange={setValue} />
      {inherited.length
        ? <p className="quiet">{t("alsoFrom", { list: inherited.map((p) => phrase(t, "p", p.name) ?? p.description).join("; ") })}</p>
        : null}
      {locked ? null : <div><Button type="submit" variant="primary" loading={save.busy}>{t("save")}</Button></div>}
    </form>
  );
}

function Holders({ role }: { role: Role }) {
  const t = teamTexts.useText();
  const links = useLinks();
  const nameOfRole = useRoleName();
  const may = useAtomValue(mayAtom);
  const list = useAtomValue(holdersAtom);
  const reload = useSetAtom(holdersAtom);
  const reloadRoles = useSetAtom(rolesAtom);
  const page = useAtomValue(holdersPageAtom);
  const setPage = useSetAtom(holdersPageAtom);
  const [giving, setGiving] = useState(false);
  const done = () => {
    setGiving(false);
    reload();
    reloadRoles();
  };
  const taking = useTakeRole(done);
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>{t("whoHasIt")}</h2>
        {role.manageable && may.users ? <Button size="sm" icon="plus" onClick={() => setGiving(true)}>{t("addTo")}</Button> : null}
      </div>
      <ListTable
        list={list}
        reload={reload}
        page={page}
        onPage={setPage}
        rows={3}
        caption={t("whoHasIt")}
        rowKey={(p) => p.objectId}
        empty={<p className="quiet">{t("nobodyHere")}</p>}
        columns={[
          {
            key: "person",
            header: t("person"),
            pinned: "start",
            render: (p) => (
              <span className="book__name">
                {may.users ? <a className="z-link" {...links.to(`people/${encodeURIComponent(p.objectId)}`)}>{nameOf(p)}</a> : nameOf(p)}
                {p.username && p.email ? <span className="quiet under">{p.email}</span> : null}
              </span>
            ),
          },
          ...(role.manageable
            ? [{
              key: "do",
              header: "",
              align: "end" as const,
              render: (p: { objectId: string; username: string | null; email: string | null }) => (
                <IconButton
                  icon="x-mark"
                  variant="ghost"
                  label={t("takeRoleOf", { role: nameOfRole(role.name), name: nameOf(p) })}
                  onClick={() => taking.ask({ person: p, role: role.name })}
                />
              ),
            }]
            : []),
        ]}
      />
      {giving ? <GiveRole role={role.name} onClose={() => setGiving(false)} onDone={done} /> : null}
      {taking.dialog}
    </section>
  );
}

function One({ role, catalogue }: { role: Role; catalogue: Permission[] }) {
  const t = teamTexts.useText();
  const c = texts.useText();
  const links = useLinks();
  const nameOfRole = useRoleName();
  const whyNot = useWhyNot();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayAtom);
  const reload = useSetAtom(rolesAtom);
  const [deleting, setDeleting] = useState(false);
  const name = nameOfRole(role.name);
  const remove = useQuickTask(async () => {
    await saying(zenith.call(rolePath(role.name), { method: "DELETE" }), { 409: t("lastManager"), 403: t("notYours") });
    toast({ title: t("roleDeleted", { role: name }), intent: "success" });
    links.go("roles", true);
    reload();
  });
  return (
    <Screen
      wide
      title={name}
      above={<a className="z-link" {...links.to("roles")}>{c("roles-area")}</a>}
      beside={role.base ? <Badge>{t("ofZenith")}</Badge> : null}
      actions={role.manageable && !role.base ? <Button icon="trash" onClick={() => setDeleting(true)}>{t("deleteRole")}</Button> : null}
    >
      {may.giveRoles && !role.manageable ? <Alert tone="info">{whyNot(role)}</Alert> : null}
      <div className="record">
        <div className="record__main">
          <section className="panel">
            <h2>{t("permissions")}</h2>
            <Allows role={role} catalogue={catalogue} />
          </section>
        </div>
        <div className="record__side"><Holders role={role} /></div>
      </div>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        intent="danger"
        title={t("deleteRoleTitle", { role: name })}
        description={t("deleteRoleHint", { n: role.people ?? 0 })}
        confirmLabel={t("deleteRole")}
        cancelLabel={c("cancel")}
        onConfirm={() => void remove.start()}
      />
    </Screen>
  );
}

export default function RolePage() {
  const t = teamTexts.useText();
  const c = texts.useText();
  const links = useLinks();
  const list = useAtomValue(rolesAtom);
  const reload = useSetAtom(rolesAtom);
  const role = useAtomValue(roleAtom);
  if (!list.data) return <Screen title={c("roles-area")}><Loaded of={list} reload={reload} rows={6}>{() => null}</Loaded></Screen>;
  if (!role) {
    return (
      <Screen title={c("roles-area")}>
        <EmptyState
          icon="shield-check"
          headingLevel={2}
          title={t("goneRole")}
          description={t("goneRoleHint")}
          action={<Button onClick={() => links.go("roles")}>{t("backToRoles")}</Button>}
        />
      </Screen>
    );
  }
  return <One key={role.name} role={role} catalogue={list.data.permissions} />;
}
