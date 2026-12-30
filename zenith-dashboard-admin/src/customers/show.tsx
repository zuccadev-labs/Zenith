/** How a customer and its licences are told on the screens. */
import { useAtomValue } from "jotai";
import type { ReactNode } from "react";
import { Badge, Combobox } from "@zuccadev-labs/zuix/zui";
import { ApiError } from "@core/api/client";
import { zenithAtom } from "../state";
import { useLinks } from "../ui/links";
import { allowsAtom, type Customer, CUSTOMERS, type Licence, type Limits, type LimitSpec, type MicroApp, standing } from "./data";
import { type CustomerText, customerTexts, wordOf } from "./texts";

export function CustomerStatus({ of }: { of: Customer["status"] }) {
  const t = customerTexts.useText();
  return <Badge tone={of === "active" ? "success" : "warning"}>{t(of)}</Badge>;
}

const TONES = { active: "success", suspended: "warning", revoked: "neutral", expired: "danger", grace: "warning", waiting: "info" } as const;
export function LicenceStatus({ of }: { of: Licence }) {
  const t = customerTexts.useText();
  const now = standing(of);
  return <Badge tone={TONES[now]}>{t(`is_${now}`)}</Badge>;
}

/** The way to a customer, for whoever may read them. */
export function CustomerLink({ id, children }: { id: string; children: ReactNode }) {
  const links = useLinks();
  return useAtomValue(allowsAtom).readCustomers
    ? <a className="z-link" {...links.to(`customers/${encodeURIComponent(id)}`)}>{children}</a>
    : <>{children}</>;
}

/** Chooses a customer, searched in Zenith as one types. */
export function CustomerPicker({ value, label, onChange, invalid }: {
  value: string | null;
  label: string;
  onChange: (id: string | null, name: string) => void;
  invalid?: boolean;
}) {
  const t = customerTexts.useText();
  const zenith = useAtomValue(zenithAtom)!;
  return (
    <Combobox
      value={value}
      selectedOptions={value ? [{ value, label }] : []}
      loadOptions={async (q, { signal }) => {
        const { results } = await zenith.call<{ results: Customer[] }>(CUSTOMERS, { query: { q: q.trim() || undefined, limit: 20 }, signal });
        return results.map((c) => ({ value: c.tenantId, label: c.name }));
      }}
      onValueChange={(id, option) => onChange(id, option?.label ?? "")}
      placeholder={t("chooseCustomer")}
      emptyText={t("noCustomerFound")}
      clearable
      invalid={invalid}
    />
  );
}

export interface Person {
  objectId: string;
  username: string | null;
  email: string | null;
}
/** Chooses a person of the app by name or email. `from` is the route that searches them. */
export function UserPicker({ from, value, onChange, invalid }: {
  from: string;
  value: Person | null;
  onChange: (person: Person | null) => void;
  invalid?: boolean;
}) {
  const t = customerTexts.useText();
  const zenith = useAtomValue(zenithAtom)!;
  const option = (p: Person) => ({ value: p.objectId, label: [p.username, p.email].filter(Boolean).join(", ") || t("missingAccount"), person: p });
  return (
    <Combobox
      value={value?.objectId ?? null}
      selectedOptions={value ? [option(value)] : []}
      loadOptions={async (q, { signal }) =>
        (await zenith.call<{ results: Person[] }>(from, { query: { q: q.trim() || undefined, limit: 20, order: "username" }, signal })).results
          .map(option)}
      onValueChange={(_id, chosen) => onChange((chosen as ReturnType<typeof option> | null)?.person ?? null)}
      placeholder={t("choosePerson")}
      emptyText={t("noResults")}
      clearable
      invalid={invalid}
    />
  );
}

/** Says a refusal of Zenith in the words of the screen: by its status or, when it is not enough, by its code. */
export async function saying<T>(run: Promise<T>, words: Partial<Record<number, string>>): Promise<T> {
  try {
    return await run;
  } catch (e) {
    const words_ = e instanceof ApiError ? words[e.code ?? 0] ?? words[e.status] : undefined;
    // Without its status: that would be told in general words.
    throw words_ ? new Error(words_) : e;
  }
}

/** "Requests per month": a limit of Zenith's, one the app names, or one it only wrote. */
export function limitName(t: CustomerText, name: string, spec?: LimitSpec): string {
  const ours = wordOf(t, "l", name);
  if (ours !== name) return ours;
  if (spec?.label) return spec.label;
  const words = name.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
/** The limits a plan or a licence sets, that are figures or no limit at all: the rest are settings of the app. */
export const caps = (limits: Limits | undefined): [string, number | null][] =>
  Object.entries(limits ?? {}).filter((e): e is [string, number | null] => (e[1] === null || typeof e[1] === "number") && !e[0].startsWith("feature_"));

/** "Requests per month: 1,000", one under the other. */
export function LimitList({ limits, app, number }: { limits: Limits | undefined; app?: MicroApp; number: (n: number) => string }) {
  const t = customerTexts.useText();
  const all = caps(limits);
  if (!all.length) return <span className="quiet">{t("nothing")}</span>;
  return (
    <ul className="limits">
      {all.map(([name, n]) => (
        <li key={name}>
          {limitName(t, name, app?.limitsSchema[name])}: <span className="figure">{n === null ? t("noLimit") : number(n)}</span>
        </li>
      ))}
    </ul>
  );
}
