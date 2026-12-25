import { useSyncExternalStore } from "react";

const query = window.matchMedia("(max-width: 700px)");
const listen = (fn: () => void) => {
  query.addEventListener("change", fn);
  return () => query.removeEventListener("change", fn);
};

/** Whether there is no room to keep a column fixed at the side. */
export const useNarrow = (): boolean => useSyncExternalStore(listen, () => query.matches);
