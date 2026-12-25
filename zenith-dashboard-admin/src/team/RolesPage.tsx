/** The roles of the project: how many people have each, and a new one. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Button, DataTable, Field, Input, useToast } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { saying } from "../customers/show";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { useLinks } from "../ui/links";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { goodRoleName, mayAtom, ROLES, rolesAtom } from "./data";
import { useAbout, useRoleName } from "./give";
import { teamTexts } from "./texts";

function NewRole({ onClose }: { onClose: () => void }) {
  const t = teamTexts.useText();
  const { toast } = useToast();
  const links = useLinks();
  const zenith = useAtomValue(zenithAtom)!;
  const reload = useSetAtom(rolesAtom);
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const [tried, setTried] = useState(false);
  return (
    <Ask
      title={t("newRole")}
      hint={t("newRoleHint")}
      action={t("create")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!goodRoleName(name)) return;
        await saying(
          zenith.call(ROLES, { method: "POST", body: { name, description: about.trim(), permissions: [] } }),
          { 137: t("takenRole"), 403: t("onlyServer") },
        );
        toast({ title: t("roleCreated", { role: name }), intent: "success" });
        reload();
        links.go(`roles/${encodeURIComponent(name)}`);
      }}
    >
      <Field
        label={t("roleName")}
        hint={t("roleNameHint")}
        required
        error={tried && !goodRoleName(name) ? t(name ? "badRoleName" : "requiredField") : undefined}
      >
        <Input
          name="name"
          maxLength={64}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={name}
          onChange={(e) => setName(e.target.value.trim())}
        />
      </Field>
      <Field label={t("about")}>
        <Input name="about" maxLength={300} autoComplete="off" value={about} onChange={(e) => setAbout(e.target.value)} />
      </Field>
    </Ask>
  );
}

export default function RolesPage() {
  const t = teamTexts.useText();
  const c = texts.useText();
  const { locale } = useFormat();
  const links = useLinks();
  const nameOfRole = useRoleName();
  const about = useAbout();
  const may = useAtomValue(mayAtom);
  const list = useAtomValue(rolesAtom);
  const reload = useSetAtom(rolesAtom);
  const [creating, setCreating] = useState(false);
  return (
    <Screen
      wide
      title={c("roles-area")}
      actions={may.giveRoles ? <Button variant="primary" icon="plus" onClick={() => setCreating(true)}>{t("newRole")}</Button> : undefined}
    >
      <Loaded of={list} reload={reload} rows={6}>
        {(data) => (
          <div className="book">
            <DataTable
              framed
              caption={c("roles-area")}
              captionHidden
              locale={locale}
              rows={data?.roles ?? []}
              rowKey={(r) => r.name}
              columns={[
                {
                  key: "role",
                  header: t("role"),
                  pinned: "start",
                  render: (r) => (
                    <span className="book__name">
                      <a className="z-link" {...links.to(`roles/${encodeURIComponent(r.name)}`)}>{nameOfRole(r.name)}</a>
                    </span>
                  ),
                },
                { key: "people", header: t("whoHasIt"), render: (r) => t("howMany", { n: r.people ?? 0 }) },
                { key: "about", header: t("about"), render: (r) => <span className="book__about">{about(r)}</span> },
              ]}
            />
          </div>
        )}
      </Loaded>
      {creating ? <NewRole onClose={() => setCreating(false)} /> : null}
    </Screen>
  );
}
