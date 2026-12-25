/**
 * The areas of the dashboard, in the order of the menu. An area shows when Zenith has its piece on and the person's
 * roles reach it; opening it by its address shows Zenith's refusal, because it is Zenith that decides.
 */
import type { IconName } from "@zuccadev-labs/zuix/zicon/core";

export type ModuleId = "home" | "notifications";

export interface Module {
  id: ModuleId;
  /** After `/apps/:slug/`. */
  path: string;
  icon: IconName;
  /** The permission of Zenith that opens it. Without it, it is for whoever has signed in. */
  needs?: string;
}

export const MODULES: readonly Module[] = [
  { id: "home", path: "", icon: "home" },
  { id: "notifications", path: "notifications", icon: "bell" },
];
