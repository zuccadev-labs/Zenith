/**
 * The areas of the dashboard, in the order of the menu. An area shows when Zenith has its piece on and the person's
 * roles reach it; opening it by its address shows Zenith's refusal, because it is Zenith that decides.
 */
import type { IconName } from "@zuccadev-labs/zuix/zicon/core";

import { type BookId, BOOKS } from "./books/definitions";

export type ModuleId = "home" | "notifications" | "numbering" | "movements" | "content" | "media" | "content-types" | "customers" | "licences" | "plans" | "usage" | "billing" | "users" | "roles-area" | "audit" | "automations" | "workflows" | "campaigns" | "blog" | "forum" | "premium" | "workspaces" | "apps" | "devices" | "server" | "background" | "serverLog" | BookId;
/** What the areas of the menu have in common. */
export type GroupId = "sales" | "operations" | "contentGroup" | "community" | "reach" | "appsGroup" | "customersGroup" | "team" | "serverGroup";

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
  { id: "customers", path: "customers", icon: "building-storefront", needs: "tenants:read", piece: "multiTenant", group: "customersGroup" },
  { id: "licences", path: "licences", icon: "key", needs: "licenses:read", piece: "licenses", group: "customersGroup" },
  { id: "plans", path: "plans", icon: "adjustments-horizontal", needs: "licenses:read", piece: "licenses", group: "customersGroup" },
  { id: "usage", path: "usage", icon: "chart-bar", needs: "usage:read", piece: "metering", group: "customersGroup" },
  { id: "billing", path: "billing", icon: "credit-card", needs: "licenses:read", piece: "billing", group: "customersGroup" },
  ...(["deals", "leads", "contacts", "accounts", "activities"] as const).map((id) => book(id, "sales")),
  ...(["orders", "invoices", "products", "warehouses"] as const).map((id) => book(id, "operations")),
  { id: "movements", path: "movements", icon: "arrows-up-down", needs: "erp:read", piece: "erp", group: "operations" },
  ...(["suppliers", "employees"] as const).map((id) => book(id, "operations")),
  { id: "numbering", path: "numbering", icon: "numbered-list", needs: "erp:manage", piece: "erp", group: "operations" },
  { id: "content", path: "content", icon: "newspaper", needs: "cms:read", piece: "cms", group: "contentGroup" },
  { id: "media", path: "media", icon: "photo", needs: "cms:read", piece: "cms", group: "contentGroup" },
  { id: "content-types", path: "content-types", icon: "rectangle-stack", needs: "cms:types", piece: "cms", group: "contentGroup" },
  { id: "blog", path: "blog", icon: "document-text", needs: "community:read", piece: "blogForum", group: "community" },
  { id: "forum", path: "forum", icon: "chat-bubble-left-right", needs: "community:read", piece: "blogForum", group: "community" },
  { id: "premium", path: "paid-access", icon: "ticket", needs: "community:read", piece: "blogForum", group: "community" },
  { id: "workspaces", path: "workspaces", icon: "user-group", needs: "workspaces:read", piece: "workspace", group: "community" },
  { id: "automations", path: "automations", icon: "bolt", needs: "automation:read", piece: "automation", group: "reach" },
  { id: "workflows", path: "workflows", icon: "arrows-right-left", needs: "automation:read", piece: "workflow", group: "reach" },
  { id: "campaigns", path: "campaigns", icon: "paper-airplane", needs: "push:read", piece: "push", group: "reach" },
  { id: "apps", path: "app-versions", icon: "squares-2x2", needs: "apps:read", piece: "apps", group: "appsGroup" },
  { id: "devices", path: "devices", icon: "computer-desktop", needs: "devices:read", piece: "devices", group: "appsGroup" },
  { id: "users", path: "people", icon: "users", needs: "users:read", group: "team" },
  { id: "roles-area", path: "roles", icon: "shield-check", needs: "roles:read", group: "team" },
  { id: "audit", path: "activity-log", icon: "clipboard", needs: "audit:read", piece: "compliance", group: "team" },
  { id: "server", path: "server", icon: "server-stack", needs: "system:read", group: "serverGroup" },
  { id: "background", path: "background", icon: "queue-list", needs: "system:read", group: "serverGroup" },
  { id: "serverLog", path: "server-log", icon: "command-line", needs: "logs:read", group: "serverGroup" },
];
