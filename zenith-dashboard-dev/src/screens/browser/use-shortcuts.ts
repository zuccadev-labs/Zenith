import { useAtomValue, useStore } from "jotai";
import { useEffect } from "react";
import { dialogAtom, infoOpenAtom, pressed, reloadRowsAtom, type ShortcutId, shortcutOf, shortcutsAtom } from "../../state";

/** Where letters are written, or keys already mean something else. */
const BUSY = 'input:not([type=checkbox]), textarea, select, [contenteditable="true"], [role=textbox], [role=combobox], [role=listbox], [role=menu], dialog, [role=dialog]';

/** Parse Dashboard's shortcuts, while the rows of a class are on screen. */
export function useShortcuts() {
  const store = useStore();
  const all = useAtomValue(shortcutsAtom);
  useEffect(() => {
    const run: Record<ShortcutId, () => void> = {
      dataBrowserReloadData: () => store.set(reloadRowsAtom),
      dataBrowserToggleInfoPanels: () => document.getElementById("info-toggle") && store.set(infoOpenAtom, !store.get(infoOpenAtom)),
      dataBrowserRunScriptOnSelectedRows: () => document.getElementById("run-scripts")?.click(),
      dataBrowserScrollInfoPanelsToTop: () => document.getElementById("info-panel")?.scrollTo({ top: 0 }),
    };
    const down = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.isComposing || store.get(dialogAtom)) return;
      if (e.target instanceof Element && e.target.closest(BUSY)) return;
      const now = pressed(e);
      const id = now && shortcutOf(all, now);
      if (!id) return;
      e.preventDefault();
      run[id]();
    };
    addEventListener("keydown", down);
    return () => removeEventListener("keydown", down);
  }, [all, store]);
}
