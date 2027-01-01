/** The customers of the business and what each one has: people, licences, usage and subscriptions. */
import { atom, type Getter } from "jotai";
import { ApiError } from "@core/api/client";
import type { Zenith } from "@core/api/zenith";
import { resourceAtom } from "@core/state/resource";
import type { When } from "../format";
import { can } from "../permissions";
import { meAtom, ownerOf, pathAtom, permissionsAtom, zenithAtom } from "../state";
import { type Page, pageQuery, viewAtom } from "../ui/list";

export interface Customer {
  tenantId: string;
  name: string;
  status: "active" | "suspended";
  createdAt?: When;
  /** The customer's own sign-in provider, when its people come in through it. */
  oauth?: { issuer: string };
}
export interface Member {
  userId: string;
  role: string;
  username?: string | null;
  email?: string | null;
  /** The account no longer exists. */
  missing?: boolean;
  createdAt?: When;
}
export interface Invitation {
  invitationId: string;
  email: string;
  role: string;
  expiresAt: When;
}

export const allowsAtom = atom((get) => {
  const has = get(permissionsAtom);
  const pieces = get(meAtom)?.pieces;
  const on = (piece: string) => !pieces || pieces.includes(piece);
  return {
    customers: can(has, "tenants:manage"),
    readCustomers: can(has, "tenants:read") && on("multiTenant"),
    users: can(has, "users:read"),
    licences: can(has, "licenses:manage"),
    readLicences: can(has, "licenses:read") && on("licenses"),
    refunds: can(has, "payments:refund"),
    plans: can(has, "plans:manage"),
    usage: can(has, "usage:read") && on("metering"),
    readSubscriptions: can(has, "licenses:read") && on("billing"),
    readAi: can(has, "tenants:read") && on("ai"),
  };
});

export const CUSTOMERS = "/admin/tenants";
export const LICENCES = "/admin/licenses";
export const SUBSCRIPTIONS = "/admin/billing/subscriptions";
export const customerPath = (id: string, step = ""): string => `${CUSTOMERS}/${encodeURIComponent(id)}${step}`;
export const planPath = (app: string, plan: string): string =>
  `/admin/plans/${encodeURIComponent(app)}/${encodeURIComponent(plan)}`;

/** The end of a customer's address, from its name. */
export const addressOf = (name: string): string =>
  name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64)
    .replace(/-+$/, "");
export const goodAddress = (text: string): boolean => /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(text);
/** A role inside a customer is a word of the app's own. */
export const goodRole = goodAddress;

export const customersViewAtom = viewAtom({ q: "", status: "" });
export const customersAtom = resourceAtom<Page<Customer>>((get, signal) => {
  const { q, status, page } = get(customersViewAtom);
  return get(zenithAtom)?.call(CUSTOMERS, {
    query: { q: q.trim() || undefined, status: status || undefined, ...pageQuery(page) },
    signal,
  });
}, ownerOf);

/** The customer on screen, by the address. */
export const customerIdAtom = atom((get) => {
  const [, , , area, id] = get(pathAtom)?.split("/") ?? [];
  return area === "customers" && id ? decodeURIComponent(id) : null;
});
const keyOf = (get: Getter): string => `${ownerOf(get)}\0${get(customerIdAtom)}`;
/** Something of the customer on screen; null when it is not for this person. */
const part = <T>(
  load: (zenith: Zenith, id: string, signal: AbortSignal, get: Getter) => Promise<T>,
  allowed: (get: Getter) => boolean = () => true,
) =>
  resourceAtom<T | null>((get, signal) => {
    const zenith = get(zenithAtom), id = get(customerIdAtom);
    if (!zenith || !id) return undefined;
    return allowed(get) ? load(zenith, id, signal, get) : Promise.resolve(null);
  }, keyOf);

export const customerAtom = part<Customer>((zenith, id, signal) => zenith.call(customerPath(id), { signal }));
export const goneAtom = atom((get) => {
  const { status, error } = get(customerAtom);
  return status === "error" && error instanceof ApiError && error.status === 404;
});

/** The page of a list of the customer, which starts again with each one. */
const customerPage = () => {
  const held = atom({ id: "", page: 1 });
  return atom(
    (get) => {
      const now = get(held);
      return now.id === get(customerIdAtom) ? now.page : 1;
    },
    (get, set, page: number) => set(held, { id: get(customerIdAtom) ?? "", page }),
  );
};
export const membersPageAtom = customerPage();
export const membersAtom = part<Page<Member>>((zenith, id, signal, get) =>
  zenith.call(customerPath(id, "/members"), { query: pageQuery(get(membersPageAtom)), signal }));
export const invitationsAtom = part<Invitation[]>((zenith, id, signal) =>
  zenith.call<{ results: Invitation[] }>(customerPath(id, "/invitations"), { signal }).then((r) => r.results));

// ── Its own AI service ──
export interface AiService {
  id: string;
  name: string;
  models: string[];
  needsBaseURL: boolean;
}
/** What Zenith tells of it: never the key. */
export interface AiConnection {
  service: string;
  model: string;
  baseURL?: string;
  limits?: Record<string, number>;
  updatedAt?: When;
}
export interface CustomerAi {
  services: AiService[];
  connection: AiConnection | null;
}
/** Nothing, when Zenith answers one of these: the server does not offer it, or there is none yet. */
const orNull = <T>(run: Promise<T>, ...statuses: number[]): Promise<T | null> =>
  run.catch((e) => {
    if (e instanceof ApiError && statuses.includes(e.status)) return null;
    throw e;
  });
export const customerAiAtom = part<CustomerAi | null>(async (zenith, id, signal) => {
  const offered = await orNull(zenith.call<{ results: AiService[] }>("/admin/ai/services", { signal }), 404, 501);
  if (!offered) return null;
  return {
    services: offered.results,
    connection: await orNull(zenith.call<AiConnection>(customerPath(id, "/ai"), { signal }), 404),
  };
}, (get) => get(allowsAtom).readAi);

/** Without the slash at the end, as Zenith keeps it. */
export const tidyUrl = (text: string): string => text.trim().replace(/\/+$/, "");
export const goodUrl = (text: string): boolean => {
  const u = URL.canParse(text) ? new URL(text) : null;
  return u?.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash;
};
/** Zenith keeps the stored key only for the same service at the same address: another one would receive it. */
export const needsKey = (before: AiConnection | null, service: string, baseURL: string): boolean =>
  !before || before.service !== service || (before.baseURL ?? "") !== baseURL;

// ── Its own bucket ──
/** What Zenith tells of it: never the key. */
export interface Bucket {
  bucket: string;
  endpoint?: string;
  region?: string;
  pathStyle?: boolean;
  updatedAt?: When;
}
export const customerBucketAtom = part<{ connection: Bucket | null } | null>((zenith, id, signal) =>
  orNull(
    orNull(zenith.call<Bucket>(customerPath(id, "/bucket"), { signal }), 404).then((connection) => ({ connection })),
    501,
  ), (get) => get(allowsAtom).readCustomers);

/** `https://host[:port]` and nothing else, as Zenith asks for it. */
export const goodHost = (text: string): boolean => goodUrl(text) && new URL(text).pathname === "/";

// ── Licences and plans ──
export type Limits = Record<string, unknown>;
export interface LimitSpec {
  type?: "integer" | "number";
  label: string;
  description?: string;
  unit?: string;
  min?: number;
}
export interface MicroApp {
  id: string;
  name?: string;
  limitsSchema: Record<string, LimitSpec>;
  /** What each plan gives now, and what the app gave it before anyone changed it. */
  plans: Record<string, Limits>;
  declaredPlans: Record<string, Limits>;
  overrides: Record<string, Record<string, number | null>>;
}
export interface Licence {
  objectId: string;
  tenantId: string;
  app: string;
  plan: string;
  status: "active" | "suspended" | "revoked";
  limits?: Limits;
  unlimited?: boolean;
  startsAt?: When;
  expiresAt?: When;
  /** Days it keeps working after its end. */
  graceDays?: number | null;
  /** The subscription that pays for it, and says its end. */
  subscriptionId?: string | null;
}
export interface LicencesPage extends Page<Licence> {
  names: Record<string, string>;
}

export const appsAtom = resourceAtom<MicroApp[]>((get, signal) =>
  get(zenithAtom)?.call<{ results: MicroApp[] }>(`${LICENCES}/apps`, { signal }).then((r) => r.results), ownerOf);
export const nameOfApp = (apps: readonly MicroApp[] | undefined, id: string): string =>
  apps?.find((a) => a.id === id)?.name ?? id;

export const licencesViewAtom = viewAtom({ app: "", status: "" });
export const licencesAtom = resourceAtom<LicencesPage>((get, signal) => {
  const { app, status, page } = get(licencesViewAtom);
  return get(zenithAtom)?.call(LICENCES, { query: { app: app || undefined, status: status || undefined, ...pageQuery(page) }, signal });
}, ownerOf);
export const customerLicencesPageAtom = customerPage();
export const customerLicencesAtom = part<Page<Licence>>(
  (zenith, id, signal, get) => zenith.call(LICENCES, { query: { tenantId: id, ...pageQuery(get(customerLicencesPageAtom)) }, signal }),
  (get) => get(allowsAtom).readLicences,
);

/** Where a licence stands today: its dates count as much as what somebody set. */
export function standing(l: Licence, now = Date.now()): "active" | "suspended" | "revoked" | "expired" | "grace" | "waiting" {
  if (l.status !== "active") return l.status;
  const at = (when: When) => Date.parse(typeof when === "object" ? when?.iso ?? "" : when ?? "");
  if (at(l.expiresAt) <= now) return at(l.expiresAt) + (l.graceDays ?? 0) * 864e5 > now ? "grace" : "expired";
  return at(l.startsAt) > now ? "waiting" : "active";
}

// ── Usage ──
export interface Counts {
  ok: number;
  error: number;
  denied: number;
}
export interface Usage {
  month: string;
  totals: Counts & { billable: number };
  byTenant?: Record<string, Counts>;
  byMicroApp?: Record<string, Counts>;
  byDay?: Record<string, Counts>;
  names?: Record<string, string>;
}
/** The month on screen; until one is chosen, the one Zenith is counting. */
export const monthAtom = atom<string | null>(null);
const usageOf = (zenith: Zenith, month: string | null, query: Record<string, string>, signal: AbortSignal): Promise<Usage> =>
  zenith.call("/admin/usage", { query: { month: month ?? undefined, ...query }, signal });
export const usageAtom = resourceAtom<Usage>((get, signal) => {
  const zenith = get(zenithAtom);
  return zenith ? usageOf(zenith, get(monthAtom), { by: "tenantId" }, signal) : undefined;
}, (get) => `${ownerOf(get)}\0${get(monthAtom)}`);
export const customerUsageAtom = part<Usage>(
  (zenith, id, signal, get) => usageOf(zenith, get(monthAtom), { tenantId: id, by: "day,microApp" }, signal),
  (get) => get(allowsAtom).usage,
);

/** Every day of the month, also those without a request: a gap would read as no days at all. */
export function daysOf(usage: Usage): { day: string; requests: number }[] {
  const [y, m] = usage.month.split("-").map(Number);
  return Array.from({ length: new Date(Date.UTC(y!, m!, 0)).getUTCDate() }, (_, i) => {
    const day = `${usage.month}-${String(i + 1).padStart(2, "0")}`;
    const n = usage.byDay?.[day];
    return { day, requests: n ? n.ok + n.error : 0 };
  });
}

// ── Subscriptions ──
export interface Subscription {
  subscriptionId: string;
  userId: string | null;
  status: string;
  priceIds: string[];
  currentPeriodEnd: When;
  cancelAtPeriodEnd: boolean;
}
export interface SubscriptionsPage extends Page<Subscription> {
  names: Record<string, string>;
  /** Whether Zenith has the key of the payments provider. */
  configured: boolean;
}
export interface Price {
  id: string;
  name: string;
  amount: number | null;
  currency: string;
  interval: string;
  intervalCount: number;
  metered: boolean;
}
export interface Bill {
  id: string;
  status: string | null;
  currency: string;
  amountDue: number;
  amountPaid: number;
  /** An older Zenith does not say it, and does not give money back either. */
  amountRefunded?: number;
  created: number;
  hostedInvoiceUrl: string | null;
}
export const subscriptionsViewAtom = viewAtom({ status: "" });
export const subscriptionsAtom = resourceAtom<SubscriptionsPage>((get, signal) => {
  const { status, page } = get(subscriptionsViewAtom);
  return get(zenithAtom)?.call(SUBSCRIPTIONS, { query: { status: status || undefined, ...pageQuery(page) }, signal });
}, ownerOf);
/** What people can be subscribed to. Only asked for when there is a provider to ask. */
/** The ones that can pay for a licence. shortcut: the 1000 that changed last; a search in Zenith when a business has more. */
export const payersAtom = resourceAtom<SubscriptionsPage>((get, signal) =>
  get(allowsAtom).readSubscriptions ? get(zenithAtom)?.call(SUBSCRIPTIONS, { query: { limit: 1000 }, signal }) : undefined, ownerOf);
/** The states a subscription does not come back from. */
export const OVER = ["canceled", "incomplete_expired"];
export const pricesAtom = resourceAtom<Price[]>((get, signal) =>
  get(subscriptionsAtom).data?.configured
    ? get(zenithAtom)?.call<{ results: Price[] }>("/admin/billing/prices", { signal }).then((r) => r.results)
    : undefined, ownerOf);

/** A sum in the smallest unit of its currency, as payment providers write it: not every currency has two decimals. */
/** How many decimals a currency has: the yen has none. */
const decimalsOf = (currency: string): number =>
  new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
export const toMinor = (amount: number, currency: string): number => Math.round(amount * 10 ** decimalsOf(currency));
export const fromMinor = (amount: number, currency: string): number => amount / 10 ** decimalsOf(currency);
export const minorMoney = (amount: number, currency: string, locale: string): string =>
  new Intl.NumberFormat(locale, { style: "currency", currency }).format(fromMinor(amount, currency));
