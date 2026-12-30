/** What a role allows, area by area, as boxes to tick. */
import { useId } from "react";
import { Checkbox } from "@zuccadev-labs/zuix/zui";
import { can, covers } from "../permissions";
import type { Permission } from "./data";
import { phrase, type TeamText, teamTexts } from "./texts";

/** The areas in the order of the menu; the ones a piece or the app's own code adds go after. */
const ORDER = ["tenants", "licenses", "payments", "plans", "usage", "users", "accounts", "roles", "audit", "crm", "erp", "employees", "cms", "community", "workspaces", "automation", "push", "apps", "devices", "system", "logs"];
const areaOf = (permission: string): string => permission.split(":")[0]!;

export function areasOf(catalogue: readonly Permission[]): [string, Permission[]][] {
  const areas = new Map<string, Permission[]>();
  for (const p of catalogue) areas.set(areaOf(p.name), [...areas.get(areaOf(p.name)) ?? [], p]);
  const place = (area: string) => (ORDER.indexOf(area) + 1) || ORDER.length + 1;
  // Seeing goes before changing.
  for (const all of areas.values()) all.sort((a, b) => Number(b.name.endsWith(":read")) - Number(a.name.endsWith(":read")));
  return [...areas].sort(([a], [b]) => place(a) - place(b));
}
/** The words of a permission: ours, or the ones the app's code gave it. */
const wordsOf = (t: TeamText, p: Permission): string => phrase(t, "p", p.name) ?? p.description;

/** Ticks or unticks one. What it includes goes with it, so that nothing hidden stays given. */
export function toggled(value: readonly string[], permission: string, on: boolean): string[] {
  if (!on) return value.filter((p) => p !== permission);
  return [...value.filter((p) => !can([permission], p)), permission];
}

export function Permissions({ catalogue, value, held, locked, onChange }: {
  catalogue: readonly Permission[];
  value: readonly string[];
  /** What whoever looks may do: nobody gives more. */
  held: readonly string[];
  locked: boolean;
  onChange: (value: string[]) => void;
}) {
  const t = teamTexts.useText();
  const box = (permission: string, label: string, hint?: string) => {
    // Given by a wider one that is ticked: that is the one to untick.
    const inside = value.some((p) => p !== permission && can([p], permission));
    const lacks = !locked && !covers(held, permission);
    return (
      <Checkbox
        key={permission}
        name={permission}
        checked={inside || value.includes(permission)}
        disabled={locked || inside || lacks}
        description={inside ? t("included") : lacks ? t("lacking") : hint}
        onCheckedChange={(on) => onChange(toggled(value, permission, on === true))}
      >
        {label}
      </Checkbox>
    );
  };
  // `*:manage` and the like: rare, written by hand on the server, and still to be seen.
  const others = value.filter((p) => p.startsWith("*:") && p !== "*:read");
  return (
    <div className="permissions">
      <Area name={t("acrossAreas")}>
        {box("*:read", t("seeAll"), t("seeAllHint"))}
        {others.map((p) => box(p, t("patternOf", { name: p.slice(2) })))}
      </Area>
      {areasOf(catalogue).map(([area, all]) => (
        <Area key={area} name={phrase(t, "a", area) ?? area.charAt(0).toUpperCase() + area.slice(1)}>
          {all.length > 1 || value.includes(`${area}:*`) ? box(`${area}:*`, t("allOf"), t("allOfHint")) : null}
          {all.map((p) => box(p.name, wordsOf(t, p)))}
        </Area>
      ))}
    </div>
  );
}

function Area({ name, children }: { name: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <fieldset className="permission-area" aria-labelledby={id}>
      <legend id={id}>{name}</legend>
      {children}
    </fieldset>
  );
}
