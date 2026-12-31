/** The apps the business gives its people, their versions, and the computers they are on. */
import { atom } from "jotai";
import { resourceAtom } from "@core/state/resource";
import type { When } from "../format";
import { can } from "../permissions";
import { ownerOf, permissionsAtom, zenithAtom } from "../state";
import { type Page, PAGE, viewAtom } from "../ui/list";

export const APPS = "/admin/apps";
export const DEVICES = "/admin/devices";
export const mayPublishAtom = atom((get) => can(get(permissionsAtom), "apps:publish"));
export const mayUpdateAtom = atom((get) => can(get(permissionsAtom), "devices:manage"));

export interface Release {
  releaseId: string;
  version: string;
  platform: string;
  channel: "stable" | "beta";
  notes: string | null;
  status: "draft" | "published";
  yanked: boolean;
  rolloutPercent: number;
  publishedAt: When;
}
export interface CatalogueApp {
  appId: string;
  name: string;
  description: string;
  active: boolean;
  releases: Release[];
  releasesTotal: number;
}
export interface Device {
  objectId: string;
  name: string;
  platform: string;
  arch: string;
  apps: { appId: string; version?: string; channel?: "stable" | "beta" }[];
  online: boolean;
  lastSeenAt: When;
  revoked: boolean;
  owner: { userId: string; username: string | null; email: string | null };
}

/** Page by page, as the other lists: these two routes count in `total` and call the page by its number. */
const pageOf = <T>(ask: Promise<{ results: T[]; total: number }> | undefined): Promise<Page<T>> | undefined =>
  ask?.then(({ results, total }) => ({ results, count: total }));
export const appsViewAtom = viewAtom({ q: "" });
export const appsAtom = resourceAtom((get, signal) => {
  const { q, page } = get(appsViewAtom);
  return pageOf<CatalogueApp>(get(zenithAtom)?.call(APPS, { query: { q: q.trim() || undefined, page, pageSize: PAGE }, signal }));
}, ownerOf);
export const devicesViewAtom = viewAtom({ revoked: "" });
export const devicesAtom = resourceAtom((get, signal) => {
  const { revoked, page } = get(devicesViewAtom);
  return pageOf<Device>(get(zenithAtom)?.call(DEVICES, { query: { includeRevoked: revoked || undefined, page, pageSize: PAGE }, signal }));
}, ownerOf);
