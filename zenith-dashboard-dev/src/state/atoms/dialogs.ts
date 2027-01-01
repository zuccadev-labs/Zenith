import { atom } from "jotai";
import type { ParseObject } from "@core/parse/types";
import type { ApiKey, CustomField, CustomObject, Endpoint, Flag, License, Rule, Tenant, UserSegment } from "./zenith";
import type { Script } from "./scripts";
import type { Graph } from "@core/parse/graph";
import type { FieldType } from "@core/parse/types";
import type { SavedView } from "./views";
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
  | { kind: "deleteAudience"; audience: Audience }
  /** Asks before doing something, does it and closes, or opens the dialog that `run` answers with. */
  | { kind: "confirm"; title: string; description: string; action: string; danger?: boolean; run: () => Promise<unknown> }
  /** Something shown only once, such as a key. */
  | { kind: "secret"; title: string; value: string }
  | { kind: "apiKey" }
  | { kind: "rotateKey"; apiKey: ApiKey }
  | { kind: "endpoint"; endpoint?: Endpoint }
  | { kind: "deliveries"; endpoint: Endpoint }
  | { kind: "rule"; rule?: Rule }
  | { kind: "ruleRuns"; rule: Rule }
  | { kind: "tryRule"; rule: Rule }
  | { kind: "flag"; flag?: Flag }
  | { kind: "tryFlag"; flag: Flag }
  | { kind: "device" }
  | { kind: "erasePerson"; userId: string }
  | { kind: "segment"; segment?: UserSegment }
  | { kind: "segmentPeople"; segment: UserSegment }
  | { kind: "customObject"; object?: CustomObject }
  | { kind: "customField"; object: CustomObject; field?: CustomField }
  | { kind: "tenant" }
  | { kind: "members"; tenant: Tenant }
  | { kind: "deleteTenant"; tenant: Tenant }
  | { kind: "license"; license?: License }
  | { kind: "unsigned" }
  | { kind: "script"; script: Script; className: string; ids: readonly string[]; field?: string }
  /** `view` is where the form starts; with `saved`, it replaces the one of that name. */
  | { kind: "view"; view?: Partial<SavedView>; saved?: string }
  /** A chart over rows with these columns. */
  | { kind: "graph"; graph?: Graph; columns: readonly GraphColumn[]; save: (graph: Graph) => void; remove?: () => void };

export interface GraphColumn {
  name: string;
  type: FieldType;
}

export const dialogAtom = atom<Dialog | null>(null);
