/** The series that number orders and invoices. */
import { resourceAtom } from "@core/state/resource";
import { can } from "../permissions";
import { ownerOf, permissionsAtom, zenithAtom } from "../state";

export const KINDS = ["invoice", "sale", "purchase"] as const;
export interface Series {
  objectId: string;
  kind: typeof KINDS[number];
  name: string;
  prefix: string;
  start: number;
  digits: number;
  isDefault: boolean;
  /** It has given a number: its prefix, its start and its digits stay. */
  used: boolean;
  last?: string;
  next: string;
}
export const SERIES = "/admin/erp/series";
export const seriesAtom = resourceAtom<{ results: Series[]; consecutive: boolean }>((get, signal) => {
  if (!can(get(permissionsAtom), "erp:read")) return undefined;
  return get(zenithAtom)?.call(SERIES, { signal });
}, ownerOf);
