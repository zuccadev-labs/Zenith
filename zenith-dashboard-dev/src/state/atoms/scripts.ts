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
  classes: { name: string; fields?: ScriptField[] }[];
  cloudCodeFunction: string;
  showConfirmationDialog?: boolean;
  confirmationDialogStyle?: string;
  /** Rows of a selection it runs on at the same time; one by default. */
  executionBatchSize?: number;
}
export interface ScriptField {
  /** A field, or `*` for any. */
  name: string;
  /** The text of a function of the cell's value: whether the script is offered on it. Runs in the console's sandbox. */
  validator?: string;
}
const nameOf = (v: unknown): string | undefined =>
  typeof v === "string" ? v : typeof (v as { name?: unknown } | null)?.name === "string" ? (v as { name: string }).name : undefined;

/** Shape shared by `scripts` and `infoPanel`. Classes are names, or `{ name, fields }` for a script of some fields. */
export function readScripts(raw: unknown[]): Script[] {
  return raw.flatMap((x): Script[] => {
    const s = x as Partial<Omit<Script, "classes">> & { classes?: unknown[] } | null;
    if (typeof s?.title !== "string" || typeof s.cloudCodeFunction !== "string" || !Array.isArray(s.classes)) return [];
    const classes = s.classes.flatMap((c) => {
      const name = nameOf(c);
      const raw = (c as { fields?: unknown }).fields;
      if (!name) return [];
      if (!Array.isArray(raw)) return [{ name }];
      const fields = raw.flatMap((f): ScriptField[] => {
        const field = nameOf(f);
        const validator = (f as ScriptField).validator;
        return field ? [{ name: field, ...(typeof validator === "string" ? { validator } : {}) }] : [];
      });
      return [{ name, fields }];
    });
    const size = Math.trunc(Number(s.executionBatchSize));
    return [{ ...(s as Script), classes, executionBatchSize: size >= 1 ? Math.min(size, 50) : 1 }];
  });
}

/** Scripts and panels of the open class. Running a function is a write: a read-only account has none. */
const of = (field: "scripts" | "infoPanel") =>
  atom((get): Script[] => {
    const className = get(classNameAtom);
    if (!className || !get(canWriteAtom)) return [];
    return readScripts(get(appAtom)?.[field] ?? []).filter((s) => s.classes.some((c) => c.name === className));
  });
export const scriptsAtom = of("scripts");
export const panelsAtom = of("infoPanel");

/** The scripts of a cell, with the rule its value has to pass. Without a field, the ones that take whole rows. */
export function scriptsFor(scripts: readonly Script[], className: string, field?: string): { script: Script; validator?: string }[] {
  return scripts.flatMap((script) => {
    const on = script.classes.find((c) => c.name === className);
    if (!on) return [];
    if (!on.fields) return [{ script }];
    const match = field && (on.fields.find((f) => f.name === field) ?? on.fields.find((f) => f.name === "*"));
    return match ? [{ script, validator: match.validator }] : [];
  });
}

/** A form a function answers with (`{ __type: "ScriptResponse", form, payload }`); another function takes what it holds. */
export interface ScriptForm {
  title?: string;
  cloudCodeFunction?: string;
  elements: FormElement[];
}
export interface FormElement {
  element: "dropDown" | "checkbox" | "toggle" | "textInput";
  name?: string;
  label?: string;
  description?: string;
  items?: { title: string; value: unknown }[];
  default?: unknown;
  labelTrue?: string;
  labelFalse?: string;
  placeholder?: string;
}
export function readForm(answer: unknown): { form: ScriptForm; payload: unknown } | undefined {
  const a = answer as { __type?: string; form?: ScriptForm; payload?: unknown } | null;
  if (a?.__type !== "ScriptResponse" || !a.form || typeof a.form !== "object") return undefined;
  const elements = Array.isArray(a.form.elements) ? a.form.elements.filter((e) => e && typeof e === "object") : [];
  return { form: { ...a.form, elements }, payload: a.payload };
}
/** The key of an element in `formData`: its name, or its place. */
export const keyOf = (e: FormElement, i: number): string => e.name || String(i);
export const startOf = (e: FormElement): unknown =>
  e.element === "dropDown" ? e.items?.[0]?.value : e.element === "textInput" ? e.default ?? "" : e.default ?? false;

export const runScriptAtom = atom(
  null,
  async (get, _set, name: string, className: string, id: string, more?: Record<string, unknown>): Promise<unknown> => {
    const { result } = await get(operatorAtom)!.call<{ result?: unknown }>(`/functions/${encodeURIComponent(name)}`, {
      method: "POST",
      body: { ...more, object: pointer(className, id) },
    });
    return result;
  },
);

/** Runs `one` for each item, `size` at a time, and tells what each gave or why it failed. */
export async function inBatches<T, R>(items: readonly T[], size: number, one: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.allSettled(items.slice(i, i + size).map(one)));
  return out;
}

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
