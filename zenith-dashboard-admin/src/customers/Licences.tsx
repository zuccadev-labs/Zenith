/** What can be done with a licence, on the list of all and on the page of its customer. */
import { useAtomValue } from "jotai";
import { useState } from "react";
import { ConfirmDialog, IconButton, Menu, useToast } from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { useQuickTask } from "../ui/use-task";
import { LICENCES, type Licence, type MicroApp, nameOfApp } from "./data";
import { LicenceForm } from "./LicenceForm";
import { customerTexts } from "./texts";

/** "From 1 March to 31 December", as much of it as there is. */
export function useTerm() {
  const t = customerTexts.useText();
  const f = useFormat();
  return (l: Licence): string => {
    const to = l.expiresAt ? `${t("until")} ${f.day(l.expiresAt)}` : t("noEnd");
    return l.startsAt ? `${t("from")} ${f.day(l.startsAt)}. ${to}` : to;
  };
}

export function LicenceMenu({ licence, name, apps, onDone }: { licence: Licence; name: string; apps: MicroApp[]; onDone: () => void }) {
  const t = customerTexts.useText();
  const c = texts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const [changing, setChanging] = useState(false);
  const [asking, setAsking] = useState(false);
  const [kind, setKind] = useState<"suspended" | "revoked">("suspended");
  const app = nameOfApp(apps, licence.app);
  const set = useQuickTask(async (status: Licence["status"]) => {
    await zenith.call(`${LICENCES}/${encodeURIComponent(licence.objectId)}`, { method: "PUT", body: { status } });
    toast({ title: t(status === "active" ? "licenceActive" : status === "revoked" ? "licenceRevoked" : "licenceSuspended"), intent: "success" });
    onDone();
  });
  const ask = (what: typeof kind) => () => {
    setKind(what);
    setAsking(true);
  };
  const title = t("licenceOf", { app, name });
  return (
    <>
      <Menu
        label={t("actionsOf", { name: title })}
        align="end"
        trigger={<IconButton icon="ellipsis-horizontal" variant="ghost" label={t("actionsOf", { name: title })} />}
        items={[
          ...(apps.some((a) => a.id === licence.app)
            ? [{ id: "change", label: t("change"), icon: "pencil" as const, onSelect: () => setChanging(true) }]
            : []),
          licence.status === "active"
            ? { id: "suspend", label: t("suspend"), icon: "pause", onSelect: ask("suspended") }
            : { id: "activate", label: t("reactivate"), icon: "play", onSelect: () => void set.start("active") },
          ...(licence.status === "revoked"
            ? []
            : [{ id: "revoke", label: t("revokeLicence"), icon: "no-circle" as const, danger: true, onSelect: ask("revoked") }]),
        ]}
      />
      {changing
        ? (
          <LicenceForm
            apps={apps}
            licence={licence}
            customer={{ id: licence.tenantId, name }}
            onClose={() => setChanging(false)}
            onDone={() => {
              setChanging(false);
              onDone();
            }}
          />
        )
        : null}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        intent="danger"
        title={t(kind === "revoked" ? "revokeTitle" : "suspendLicence")}
        description={t(kind === "revoked" ? "revokeHint" : "suspendLicenceHint", { name, app })}
        confirmLabel={t(kind === "revoked" ? "revokeLicence" : "suspend")}
        cancelLabel={c("cancel")}
        onConfirm={() => void set.start(kind)}
      />
    </>
  );
}
