import { atom } from "jotai";
import type { ParseObject } from "@core/parse/types";
import type { Audience, ConfigParam, Hook, Schedule } from "./tools";

/** The dialog on screen. Only one at a time, and whatever opens it says what it is about. */
export type Dialog =
  | { kind: "object"; className: string; mode: "add" }
  | { kind: "object"; className: string; mode: "edit" | "clone"; row: ParseObject }
  | { kind: "value"; className: string; row: ParseObject; field: string }
  | { kind: "deleteRows"; className: string; ids: readonly string[] }
  | { kind: "setField"; className: string; ids: readonly string[] }
  | { kind: "relate" }
  | { kind: "columns" }
  | { kind: "saveFilter" }
  | { kind: "newClass" }
  | { kind: "fields" }
  | { kind: "permissions" }
  | { kind: "indexes" }
  | { kind: "export"; ids?: readonly string[] }
  | { kind: "import" }
  | { kind: "purge" }
  | { kind: "deleteClass" }
  | { kind: "browseAs" }
  | { kind: "sessions"; userId: string; name: string }
  | { kind: "runFunction"; name: string }
  | { kind: "runJob"; name?: string }
  | { kind: "hook"; hook?: Hook }
  | { kind: "deleteHook"; hook: Hook }
  | { kind: "schedule"; schedule?: Schedule }
  | { kind: "deleteSchedule"; schedule: Schedule }
  | { kind: "configParam"; param?: ConfigParam }
  | { kind: "deleteParam"; param: ConfigParam }
  | { kind: "audience"; audience?: Audience }
  | { kind: "deleteAudience"; audience: Audience };

export const dialogAtom = atom<Dialog | null>(null);
