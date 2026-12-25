/**
 * The areas of the dashboard, in the order of the menu. An area shows when Zenith has its piece on and the person's
 * roles reach it; opening it by its address shows Zenith's refusal, because it is Zenith that decides.
 */
import type { IconName } from "@zuccadev-labs/zuix/zicon/core";

import { type BookId, BOOKS } from "./books/definitions";

export type ModuleId = "home" | "notifications" | "numbering" | "content" | "media" | "content-types" | BookId;
/** What the areas of the menu have in common. */
export type GroupId = "sales" | "operations" | "contentGroup";

export interface Module {
  id: ModuleId;
  /** After `/apps/:slug/`. */
  path: string;
  icon: IconName;
  /** The permission of Zenith that opens it. Without it, it is for whoever has signed in. */
  needs?: string;
  /** The piece of Zenith it needs. */
  piece?: string;
  group?: GroupId;
}

const book = (id: BookId, group: GroupId): Module => ({
  id,
  path: id,
  icon: BOOKS[id].icon,
  needs: `${BOOKS[id].area}:read`,
  piece: BOOKS[id].piece,
  group,
});

export const MODULES: readonly Module[] = [
  { id: "home", path: "", icon: "home" },
  { id: "notifications", path: "notifications", icon: "bell" },
  ...(["deals", "leads", "contacts", "accounts", "activities"] as const).map((id) => book(id, "sales")),
  ...(["orders", "invoices", "products", "suppliers", "employees"] as const).map((id) => book(id, "operations")),
  { id: "numbering", path: "numbering", icon: "numbered-list", needs: "erp:manage", piece: "erp", group: "operations" },
  { id: "content", path: "content", icon: "newspaper", needs: "cms:read", piece: "cms", group: "contentGroup" },
  { id: "media", path: "media", icon: "photo", needs: "cms:read", piece: "cms", group: "contentGroup" },
  { id: "content-types", path: "content-types", icon: "rectangle-stack", needs: "cms:types", piece: "cms", group: "contentGroup" },
];
