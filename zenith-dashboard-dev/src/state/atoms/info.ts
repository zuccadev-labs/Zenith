import { atom, type Getter } from "jotai";
import { pointer } from "@core/parse/types";
import { resourceAtom } from "@core/state/resource";
import { readPreference, writePreference } from "@core/state/storage";
import { isAllowed, isWeb } from "../../ui/media-hosts";
import { rowsAtom } from "./browser";
import { appAtom } from "./location";
import { classNameAtom } from "./schemas";
import { panelsAtom, type Script } from "./scripts";
import { operatorAtom } from "./tools";

/** Parse Dashboard's `infoPanel`: what Cloud Code says about the rows the operator is on. */

const kept = <T>(key: string, is: (v: unknown) => v is T, first: T) => {
  const value = atom(readPreference(key, is) ?? first);
  return atom((get) => get(value), (_get, set, next: T) => {
    set(value, next);
    writePreference(key, next);
  });
};
export const infoOpenAtom = kept("info-panel", (v): v is boolean => typeof v === "boolean", false);
/** How many rows are shown side by side, from the one the operator is on. */
export const INFO_ROWS = [1, 2, 3] as const;
export const infoRowsAtom = kept("info-rows", (v): v is number => INFO_ROWS.includes(v as 1), 1);

/** Automatic scroll: so many pixels every so many milliseconds. */
export interface AutoScroll {
  on: boolean;
  amount: number;
  delay: number;
}
export const autoScrollAtom = kept(
  "info-scroll",
  (v): v is AutoScroll => typeof (v as AutoScroll | null)?.on === "boolean" && Number.isFinite((v as AutoScroll).amount) && Number.isFinite((v as AutoScroll).delay),
  { on: false, amount: 120, delay: 2000 },
);

export interface PanelItem {
  type: string;
  text?: string;
  key?: string;
  value?: unknown;
  values?: { value?: unknown; url?: string; isRelativeUrl?: boolean }[];
  url?: string;
  isRelativeUrl?: boolean;
  columns?: { name: string; type?: string }[];
  rows?: Record<string, unknown>[];
  title?: string;
  cloudCodeFunction?: string;
  action?: { url?: string; method?: string; headers?: Record<string, string>; body?: unknown };
  style?: unknown;
}
export interface Segment {
  title?: string;
  items?: PanelItem[];
  style?: unknown;
  titleStyle?: unknown;
}
export interface Panel {
  title: string;
  segments: Segment[];
}
interface Prefetch {
  prefetchObjects?: number;
  prefetchStale?: number;
  prefetchImage?: boolean;
  prefetchVideo?: boolean;
  prefetchAudio?: boolean;
}

/** Asks a panel's function about a row. An answer that is not a panel is an error, never an empty panel. */
export async function askPanel(get: Getter, name: string, className: string, id: string, signal?: AbortSignal): Promise<Segment[]> {
  const { result } = await get(operatorAtom)!.call<{ result?: { panel?: { segments?: unknown } } }>(
    `/functions/${encodeURIComponent(name)}`,
    { method: "POST", body: { object: pointer(className, id) }, signal },
  );
  const segments = result?.panel?.segments;
  if (!Array.isArray(segments)) throw new Error(`${name} did not answer { panel: { segments: [] } }.`);
  return segments.filter((s): s is Segment => !!s && typeof s === "object");
}

/** What was asked ahead, for each operator. Each answer serves once, so coming back to a row asks again. */
const aheadAtom = atom((get) => (get(operatorAtom), new Map<string, { at: number; answer: Promise<Segment[]> }>()));
const keyOf = (name: string, className: string, id: string) => `${name} ${className} ${id}`;
const isStale = (at: number, seconds: unknown) => Number(seconds) > 0 && Date.now() - at >= Number(seconds) * 1000;

/** The row the panel is about, the last one the operator touched, with the moves that led to it. */
const inspected = atom<{ className: string; objectId: string; moves: number[] } | null>(null);
export const inspectedAtom = atom((get) => get(inspected), (get, set, className: string, objectId: string) => {
  const now = get(inspected);
  if (now?.objectId === objectId && now.className === className) return;
  const rows = get(rowsAtom).data ?? [];
  const at = rows.findIndex((r) => r.objectId === objectId);
  const moves = [...(now?.className === className ? now.moves : []), at].slice(-3);
  set(inspected, { className, objectId, moves });
  if (!get(infoOpenAtom)) return;
  // Three rows at the same distance, going down, tell which come next.
  const step = moves[2]! - moves[1]!;
  if (moves.length < 3 || step < 1 || moves[1]! - moves[0]! !== step) return;
  const ahead = get(aheadAtom);
  for (const p of get(panelsAtom) as (Script & Prefetch)[]) {
    for (let i = 1; i <= Math.min(Number(p.prefetchObjects) || 0, 10); i++) {
      for (const row of rows.slice(at + i * step, at + i * step + get(infoRowsAtom))) {
        const key = keyOf(p.cloudCodeFunction, className, row.objectId);
        const there = ahead.get(key);
        if (there && !isStale(there.at, p.prefetchStale)) continue;
        const answer = askPanel(get, p.cloudCodeFunction, className, row.objectId);
        ahead.set(key, { at: Date.now(), answer });
        answer.then((segments) => loadMedia(segments, p, get(appAtom)?.mediaHosts ?? []), () => ahead.delete(key));
      }
    }
  }
});

const MEDIA = { image: "prefetchImage", video: "prefetchVideo", audio: "prefetchAudio" } as const;
/** Has the browser fetch the images, video and audio of a panel before it is on screen. */
function loadMedia(segments: Segment[], panel: Prefetch, hosts: readonly string[]) {
  for (const { type, url } of segments.flatMap((s) => (Array.isArray(s.items) ? s.items : []))) {
    const option = MEDIA[type as keyof typeof MEDIA];
    if (!option || panel[option] === false || !isWeb(url) || !isAllowed(url, hosts)) continue;
    if (type === "image") {
      const image = new Image();
      image.referrerPolicy = "no-referrer";
      image.src = url;
    } else {
      const player = document.createElement(type) as HTMLMediaElement;
      player.preload = "auto";
      player.src = url;
    }
  }
}

/** The rows the panel shows. */
export const infoRowIdsAtom = atom((get): string[] => {
  const row = get(inspected);
  if (!row || row.className !== get(classNameAtom)) return [];
  const rows = get(rowsAtom).data ?? [];
  const at = rows.findIndex((r) => r.objectId === row.objectId);
  return at < 0 ? [row.objectId] : rows.slice(at, at + get(infoRowsAtom)).map((r) => r.objectId);
});

/** The ids alone, so that a new page or an edited cell does not ask again about the same rows. */
const idsKeyAtom = atom((get) => JSON.stringify(get(infoRowIdsAtom)));

export const panelDataAtom = resourceAtom(async (get, signal): Promise<{ objectId: string; panels: Panel[] }[]> => {
  const ids = JSON.parse(get(idsKeyAtom)) as string[];
  const className = get(classNameAtom);
  const panels = get(panelsAtom);
  if (!get(operatorAtom) || !className || !ids.length || !get(infoOpenAtom)) return [];
  const ahead = get(aheadAtom);
  const segments = async (p: Script & Prefetch, id: string) => {
    const key = keyOf(p.cloudCodeFunction, className, id);
    const ready = ahead.get(key);
    ahead.delete(key);
    return ready && !isStale(ready.at, p.prefetchStale) ? await ready.answer : await askPanel(get, p.cloudCodeFunction, className, id, signal);
  };
  return await Promise.all(ids.map(async (objectId) => ({
    objectId,
    panels: await Promise.all(panels.map(async (p) => ({ title: p.title, segments: await segments(p, objectId) }))),
  })));
}, (get) => get(idsKeyAtom));

/** A sub-panel's items, asked for when it is opened. */
export const askPanelAtom = atom(null, (get, _set, name: string, id: string) => askPanel(get, name, get(classNameAtom)!, id));

/**
 * What a panel's button does. A request to this app's Zenith goes through the dashboard's server, with the operator's
 * access; one to another server leaves from the browser, and the page's policy allows only `actionHosts`.
 */
export const panelActionAtom = atom(null, async (get, _set, action: PanelItem["action"]): Promise<unknown> => {
  const app = get(appAtom)!;
  const url = action?.url;
  const method = (action?.method ?? "GET").toUpperCase();
  if (!isWeb(url)) throw new Error("action.url is not a web address.");
  const at = new URL(url);
  const own = `${app.serverURL.replace(/\/+$/, "")}/`;
  const body = method === "GET" || method === "HEAD" ? undefined : action!.body;
  if (at.href.startsWith(own)) {
    return await get(operatorAtom)!.call(`/${at.href.slice(own.length)}`, { method: method as "POST", body });
  }
  if (!isAllowed(url, app.actionHosts)) throw new Error(`${at.host} is not in this app's actionHosts.`);
  const res = await fetch(url, {
    method,
    headers: action!.headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  const text = await res.text();
  let answer: unknown = text;
  try {
    answer = JSON.parse(text);
  } catch { /* Not JSON: its text is the answer. */ }
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 300)}`);
  return answer;
});
