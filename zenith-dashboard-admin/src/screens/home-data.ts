/** What the home page counts. Each figure is its own request: one that fails says so and does not hide the rest. */
import type { Zenith } from "@core/api/zenith";
import { isMissing } from "@core/api/zenith";
import { resourceAtom } from "@core/state/resource";
import { can } from "../permissions";
import { ownerOf, permissionsAtom, zenithAtom } from "../state";

/**
 * A figure for whoever has the permission. Null when it is not for this person or this Zenith does not have it: then
 * the page says nothing about it.
 */
const figure = <T>(needs: string | null, load: (zenith: Zenith, signal: AbortSignal) => Promise<T>) =>
  resourceAtom<T | null>((get, signal) => {
    const zenith = get(zenithAtom);
    if (!zenith) return undefined;
    if (needs && !can(get(permissionsAtom), needs)) return Promise.resolve(null);
    return load(zenith, signal).catch((e) => {
      if (isMissing(e)) return null;
      throw e;
    });
  }, ownerOf);

const NONE = { limit: 0, count: 1 };
type Counted<T = unknown> = { results: T[]; count: number };

export interface Customers {
  total: number;
  suspended: number;
}
export const customersAtom = figure("tenants:read", async (zenith, signal): Promise<Customers> => {
  const [all, off] = await Promise.all([
    zenith.call<Counted>("/admin/tenants", { query: NONE, signal }),
    zenith.call<Counted>("/admin/tenants", { query: { ...NONE, status: "suspended" }, signal }),
  ]);
  return { total: all.count, suspended: off.count };
});

/** What each customer is called, to say it instead of its id. */
export const customerNamesAtom = figure("tenants:read", async (zenith, signal) => {
  const { results } = await zenith.call<Counted<{ tenantId: string; name?: string }>>("/admin/tenants", { signal });
  return Object.fromEntries(results.map((r) => [r.tenantId, r.name || r.tenantId]));
});

export const licencesAtom = figure(
  "licenses:read",
  async (zenith, signal) =>
    (await zenith.call<Counted>("/admin/licenses", { query: { ...NONE, status: "active" }, signal })).count,
);

export const peopleAtom = figure("users:read", async (zenith, signal) => {
  const { count } = await zenith.call<{ count: number }>("/admin/users", { query: { count: 1, limit: 0 }, signal });
  return count;
});

export interface Usage {
  month: string;
  /** Requests answered to each customer. What belongs to none (the team's own work, this dashboard) is not here. */
  byCustomer: { id: string; requests: number }[];
}
export const usageAtom = figure("usage:read", async (zenith, signal): Promise<Usage> => {
  const u = await zenith.call<{
    month: string;
    byTenant?: Record<string, { ok: number; error: number }>;
  }>("/admin/usage", { signal });
  return {
    month: u.month,
    byCustomer: Object.entries(u.byTenant ?? {})
      .map(([id, n]) => ({ id, requests: n.ok + n.error }))
      .filter((r) => r.id !== "-" && r.requests > 0)
      .sort((a, b) => b.requests - a.requests),
  };
});

export interface Stage {
  stage: string;
  count: number;
  totals: { currency: string; amount: number }[];
}
/** What the team may still sell, by stage. */
export const stagesAtom = figure("crm:read", async (zenith, signal) => {
  const { stages } = await zenith.call<{ stages: Stage[] }>("/admin/crm/pipeline/summary", { signal });
  const order = ["new", "contacted", "qualified", "proposal", "negotiation"];
  const place = (s: string) => order.includes(s) ? order.indexOf(s) : order.length;
  return stages.filter((s) => s.stage !== "won" && s.stage !== "lost").sort((a, b) => place(a.stage) - place(b.stage));
});

export interface Task {
  objectId: string;
  title: string;
  status: string;
  dueAt?: string | { iso: string };
}
export const tasksAtom = figure(null, async (zenith, signal) => {
  const { results } = await zenith.call<{ results: Task[] }>("/zen/tasks", { signal });
  return results.filter((r) => r.status !== "done");
});
