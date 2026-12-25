import { atom } from "jotai";
import { pointer } from "@core/parse/types";
import { resourceAtom } from "@core/state/resource";
import { readPreference, writePreference } from "@core/state/storage";
import { appAtom, canWriteAtom } from "./location";
import { classNameAtom } from "./schemas";
import { operatorAtom } from "./tools";

/** A Cloud Code function offered on the rows of some classes, as Parse Dashboard's `scripts` declares it. */
export interface Script {
  title: string;
  classes: string[];
  cloudCodeFunction: string;
  showConfirmationDialog?: boolean;
  confirmationDialogStyle?: string;
}
/** Shape shared by `scripts` and `infoPanel`. Classes are names, or `{ name }` in Parse Dashboard's newer form. */
export function readScripts(raw: unknown[]): Script[] {
  return raw.flatMap((x): Script[] => {
    const s = x as Partial<Script> & { classes?: unknown[] } | null;
    if (typeof s?.title !== "string" || typeof s.cloudCodeFunction !== "string" || !Array.isArray(s.classes)) return [];
    const classes = s.classes.map((c) => (typeof c === "string" ? c : (c as { name?: string } | null)?.name ?? "")).filter(Boolean);
    return [{ ...(s as Script), classes }];
  });
}

/** Scripts and panels of the open class. Running a function is a write: a read-only account has none. */
const of = (field: "scripts" | "infoPanel") =>
  atom((get): Script[] => {
    const className = get(classNameAtom);
    if (!className || !get(canWriteAtom)) return [];
    return readScripts(get(appAtom)?.[field] ?? []).filter((s) => s.classes.includes(className));
  });
export const scriptsAtom = of("scripts");
export const panelsAtom = of("infoPanel");

export const runScriptAtom = atom(null, async (get, _set, script: Script, className: string, id: string): Promise<unknown> => {
  const { result } = await get(operatorAtom)!.call<{ result?: unknown }>(`/functions/${encodeURIComponent(script.cloudCodeFunction)}`, {
    method: "POST",
    body: { object: pointer(className, id) },
  });
  return result;
});

// The information panel

const isBoolean = (v: unknown): v is boolean => typeof v === "boolean";
const shown = atom(readPreference("info-panel", isBoolean) ?? false);
export const infoOpenAtom = atom((get) => get(shown), (_get, set, open: boolean) => {
  set(shown, open);
  writePreference("info-panel", open);
});
/** The row the panel is about: the last one the operator touched. */
export const inspectedAtom = atom<{ className: string; objectId: string } | null>(null);

export interface PanelItem {
  type: string;
  text?: string;
  key?: string;
  value?: unknown;
  url?: string;
  columns?: { name: string; type?: string }[];
  rows?: Record<string, unknown>[];
}
export interface Panel {
  title: string;
  segments: { title?: string; items: PanelItem[] }[];
}
export const panelDataAtom = resourceAtom(async (get, signal): Promise<Panel[]> => {
  const zenith = get(operatorAtom);
  const row = get(inspectedAtom);
  const panels = get(panelsAtom);
  if (!zenith || !row || row.className !== get(classNameAtom) || !get(infoOpenAtom)) return [];
  return await Promise.all(panels.map(async (p) => {
    const { result } = await zenith.call<{ result?: { panel?: Partial<Panel> } }>(`/functions/${encodeURIComponent(p.cloudCodeFunction)}`, {
      method: "POST",
      body: { object: pointer(row.className, row.objectId) },
      signal,
    });
    const segments = result?.panel?.segments;
    return { title: p.title, segments: Array.isArray(segments) ? segments : [] };
  }));
}, (get) => JSON.stringify(get(inspectedAtom)));
