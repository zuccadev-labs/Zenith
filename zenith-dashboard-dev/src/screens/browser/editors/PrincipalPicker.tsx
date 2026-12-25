import { useState } from "react";
import { Button, Input, Select } from "@zuccadev-labs/zuix/zui";
import { PRINCIPAL, SIGNED_IN } from "@core/parse/permissions";
import { texts } from "../../../i18n";
import { PointerPicker } from "./PointerPicker";

type T = ReturnType<typeof texts.translate>;
type Kind = "public" | "user" | "role" | "tenant";

export function principalLabel(who: string, t: T): string {
  if (who === "*") return t("everyone");
  if (who === SIGNED_IN || who === "authenticated") return t("signedIn");
  if (who.startsWith("role:")) return t("roleNamed", { name: who.slice(5) });
  if (who.startsWith("tenant:")) return t("tenantNamed", { name: who.slice(7) });
  if (who.startsWith("userField:")) return t("userInField", { name: who.slice(10) });
  return t("userNamed", { name: who });
}

/** Adds everyone, a user, a role or a tenant to a list of permissions. */
export function PrincipalPicker({ taken, onPick, onCancel }: {
  taken: readonly string[];
  onPick: (who: string) => void;
  onCancel: () => void;
}) {
  const t = texts.useText();
  const [kind, setKind] = useState<Kind>("user");
  const [value, setValue] = useState<string | null>(null);
  const who = kind === "public" ? "*" : !value ? "" : kind === "user" ? value : `${kind}:${value}`;
  const problem = who && taken.includes(who) ? t("alreadyThere") : who && !PRINCIPAL.test(who) ? t("invalidName") : null;
  return (
    <div className="picker" role="group" aria-label={t("addWho")}>
      <Select
        aria-label={t("kindOfWho")}
        value={kind}
        onValueChange={(k) => {
          setKind(k as Kind);
          setValue(null);
        }}
        options={[
          { value: "user", label: t("oneUser") },
          { value: "role", label: t("oneRole") },
          { value: "tenant", label: t("oneTenant") },
          ...(taken.includes("*") ? [] : [{ value: "public", label: t("everyone") }]),
        ]}
      />
      {kind === "user"
        ? <PointerPicker key="user" className="_User" label={t("oneUser")} value={value} onChange={setValue} />
        : kind === "role"
        ? <PointerPicker key="role" className="_Role" by="name" label={t("oneRole")} value={value} onChange={setValue} />
        : kind === "tenant"
        ? <Input aria-label={t("oneTenant")} value={value ?? ""} onChange={(e) => setValue(e.target.value)} />
        : null}
      <span className="dash-row">
        <Button size="sm" disabled={!who || !!problem} onClick={() => onPick(who)}>{t("add")}</Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>{t("cancel")}</Button>
      </span>
      {problem ? <p className="picker__error" role="alert">{problem}</p> : null}
    </div>
  );
}
