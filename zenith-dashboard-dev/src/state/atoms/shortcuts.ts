import { atom } from "jotai";
import { ownPreference } from "./settings";

/** Parse Dashboard's shortcuts, with its names, keys and shape. One that is null is off. */
export interface Shortcut {
  key: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
}
export const SHORTCUTS = {
  dataBrowserReloadData: { key: "r" },
  dataBrowserToggleInfoPanels: { key: "p" },
  dataBrowserRunScriptOnSelectedRows: { key: "s" },
  dataBrowserScrollInfoPanelsToTop: { key: "u" },
} satisfies Record<string, Shortcut>;
export type ShortcutId = keyof typeof SHORTCUTS;
export const SHORTCUT_IDS = Object.keys(SHORTCUTS) as ShortcutId[];

/** One saved: `off` instead of null, which would delete it. */
type Saved = Shortcut | { off: true };
const isSaved = (v: unknown): v is Saved => {
  const s = v as Partial<Shortcut> & { off?: unknown } | null;
  return !!s && typeof s === "object" && (s.off === true || typeof s.key === "string");
};
const saved = Object.fromEntries(
  SHORTCUT_IDS.map((id) => [id, ownPreference(() => `shortcut:${id}`, () => `settings.keyboard.binding.${id}`, isSaved)]),
) as Record<ShortcutId, ReturnType<typeof ownPreference<Saved>>>;

export const shortcutsAtom = atom(
  (get): Record<ShortcutId, Shortcut | null> =>
    Object.fromEntries(SHORTCUT_IDS.map((id) => {
      const now = get(saved[id]) ?? SHORTCUTS[id];
      return [id, "off" in now ? null : now];
    })) as Record<ShortcutId, Shortcut | null>,
  /** `undefined` goes back to the first one; null turns it off. */
  (_get, set, id: ShortcutId, to: Shortcut | null | undefined) => set(saved[id], to === undefined ? null : to ?? { off: true }),
);

const same = (a: Shortcut, b: Shortcut): boolean =>
  a.key.toLowerCase() === b.key.toLowerCase() && !!a.ctrl === !!b.ctrl && !!a.alt === !!b.alt && !!a.meta === !!b.meta &&
  // A sign such as ? needs Shift in one keyboard and not in another: what counts is the sign.
  (!!a.shift === !!b.shift || !/^[a-z]$/i.test(a.key));

/** What was pressed, or null for a modifier alone. */
export const pressed = (e: Pick<KeyboardEvent, "key" | "ctrlKey" | "shiftKey" | "altKey" | "metaKey">): Shortcut | null =>
  ["Control", "Shift", "Alt", "Meta", "AltGraph", "Dead", "Process", "CapsLock"].includes(e.key) ? null : {
    key: e.key.length === 1 ? e.key.toLowerCase() : e.key,
    ...(e.ctrlKey ? { ctrl: true } : {}),
    ...(e.shiftKey ? { shift: true } : {}),
    ...(e.altKey ? { alt: true } : {}),
    ...(e.metaKey ? { meta: true } : {}),
  };
export const shortcutOf = (all: Record<ShortcutId, Shortcut | null>, now: Shortcut): ShortcutId | undefined =>
  SHORTCUT_IDS.find((id) => all[id] && same(all[id], now));
export const spell = (s: Shortcut): string =>
  [s.ctrl && "Ctrl", s.alt && "Alt", s.meta && "Meta", s.shift && "Shift", s.key === " " ? "Space" : s.key.length === 1 ? s.key.toUpperCase() : s.key]
    .filter(Boolean).join(" + ");
