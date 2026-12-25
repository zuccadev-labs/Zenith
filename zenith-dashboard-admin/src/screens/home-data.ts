/** What the home page counts. Each figure is its own request: one that fails says so and does not hide the rest. */
import type { Zenith } from "@core/api/zenith";
import { isMissing } from "@core/api/zenith";
import { resourceAtom } from "@core/state/resource";
import { can } from "../permissions";
import { ownerOf, permissionsAtom, zenithAtom } from "../state";

/** The most rows Zenith gives of a list that has no pages: with that many there may be more. */
const CAP = 1000;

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

export interface Customers {
  total: number;
  suspended: number;
  more: boolean;
  names: Record<string, string>;
}
export const customersAtom = figure("tenants:read", async (zenith, signal): Promise<Customers> => {
  const { results } = await zenith.call<{ results: { tenantId: string; name?: string; status?: string }[] }>(
    "/admin/tenants",
    { signal },
  );
  return {
    total: results.length,
    suspended: results.filter((r) => r.status === "suspended").length,
    more: results.length >= CAP,
    names: Object.fromEntries(results.map((r) => [r.tenantId, r.name || r.tenantId])),
  };
});

export const licencesAtom = figure("licenses:read", async (zenith, signal) => {
  const { results } = await zenith.call<{ results: { status?: string }[] }>("/admin/licenses", { signal });
  return { active: results.filter((r) => r.status === "active").length, more: results.length >= CAP };
});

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

/** Without amounts: Zenith adds up different currencies as if they were one. */
export const stagesAtom = figure(null, async (zenith, signal) => {
  const { stages } = await zenith.call<{ stages: { stage: string; count: number }[] }>("/zen/crm/pipeline/summary", {
    signal,
  });
  const order = ["new", "contacted", "qualified", "proposal", "negotiation", "won", "lost"];
  const place = (s: string) => order.includes(s) ? order.indexOf(s) : order.length;
  return stages.map(({ stage, count }) => ({ stage, count })).sort((a, b) => place(a.stage) - place(b.stage));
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
