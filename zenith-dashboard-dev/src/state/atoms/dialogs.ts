import { atom } from "jotai";
import type { ParseObject } from "@core/parse/types";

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
  | { kind: "export"; ids?: readonly string[] }
  | { kind: "import" }
  | { kind: "purge" }
  | { kind: "deleteClass" }
  | { kind: "browseAs" };

export const dialogAtom = atom<Dialog | null>(null);
