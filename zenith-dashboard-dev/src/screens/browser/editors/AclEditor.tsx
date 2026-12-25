import { useState } from "react";
import { Button, Checkbox, IconButton } from "@zuccadev-labs/zuix/zui";
import { type AclRow, aclRows, toAcl } from "@core/parse/permissions";
import type { Acl } from "@core/parse/types";
import { texts } from "../../../i18n";
import { PrincipalPicker, principalLabel } from "./PrincipalPicker";

/** Who may read and write one object. */
export function AclEditor({ value, onChange }: { value: Acl | undefined; onChange: (acl: Acl) => void }) {
  const t = texts.useText();
  const [rows, setRows] = useState<AclRow[]>(() => value ? aclRows(value) : [{ who: "*", read: true, write: true }]);
  const [adding, setAdding] = useState(false);
  const change = (next: AclRow[]) => {
    setRows(next);
    onChange(toAcl(next));
  };
  const set = (who: string, part: Partial<AclRow>) => change(rows.map((r) => (r.who === who ? { ...r, ...part } : r)));
  return (
    <div className="acl">
      {rows.length
        ? (
          <table className="matrix">
            <thead>
              <tr>
                <th scope="col">{t("who")}</th>
                <th scope="col">{t("read")}</th>
                <th scope="col">{t("write")}</th>
                <th><span className="sr-only">{t("remove")}</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const name = principalLabel(r.who, t);
                return (
                  <tr key={r.who}>
                    <th scope="row">{name}</th>
                    <td>
                      <Checkbox
                        aria-label={t("canRead", { name })}
                        checked={r.read}
                        onCheckedChange={(on) => set(r.who, { read: on === true })}
                      />
                    </td>
                    <td>
                      <Checkbox
                        aria-label={t("canWrite", { name })}
                        checked={r.write}
                        onCheckedChange={(on) => set(r.who, { write: on === true })}
                      />
                    </td>
                    <td>
                      <IconButton
                        size="sm"
                        icon="x-mark"
                        label={t("removeWho", { name })}
                        onClick={() => change(rows.filter((x) => x.who !== r.who))}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )
        : <p className="muted">{t("aclMasterHint")}</p>}
      {adding
        ? (
          <PrincipalPicker
            taken={rows.map((r) => r.who)}
            onCancel={() => setAdding(false)}
            onPick={(who) => {
              change([...rows, { who, read: true, write: false }]);
              setAdding(false);
            }}
          />
        )
        : <Button size="sm" variant="ghost" icon="plus" onClick={() => setAdding(true)}>{t("addWho")}</Button>}
    </div>
  );
}
