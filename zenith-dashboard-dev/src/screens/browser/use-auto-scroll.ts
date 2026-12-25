import { type RefObject, useEffect } from "react";
import type { AutoScroll } from "../../state";

/** After the operator scrolls by hand, how long before it goes on. */
const REST = 3000;

/**
 * Parse Dashboard's automatic scroll: holding Command (or Control) while scrolling teaches how far, and the wait before
 * letting go, how often. Escape stops it, and scrolling or working in the panel pauses it.
 */
export function useAutoScroll(ref: RefObject<HTMLElement | null>, scroll: AutoScroll, change: (next: AutoScroll) => void) {
  const { on, amount, delay } = scroll;
  useEffect(() => {
    const box = ref.current;
    if (!on || !box) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    let rest = 0;
    let taught = 0;
    let last = 0;
    const timer = setInterval(() => {
      if (taught || Date.now() < rest || box.contains(document.activeElement) && document.activeElement !== box) return;
      box.scrollBy({ top: amount, behavior: still.matches ? "instant" : "smooth" });
    }, delay);
    const pause = () => void (rest = Date.now() + REST);
    const wheel = (e: WheelEvent) => {
      if (!e.metaKey && !e.ctrlKey) return pause();
      // With Control the browser would zoom the page.
      e.preventDefault();
      if (e.ctrlKey) box.scrollBy({ top: e.deltaY });
      taught += e.deltaY;
      last = Date.now();
    };
    const up = (e: KeyboardEvent) => {
      if ((e.key !== "Meta" && e.key !== "Control") || !taught) return;
      change({ on: true, amount: Math.round(taught), delay: Math.min(Math.max(Date.now() - last, 250), 60_000) });
      taught = 0;
    };
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) change({ on: false, amount, delay });
    };
    box.addEventListener("wheel", wheel, { passive: false });
    box.addEventListener("pointerdown", pause);
    addEventListener("keyup", up);
    addEventListener("keydown", down);
    return () => {
      clearInterval(timer);
      box.removeEventListener("wheel", wheel);
      box.removeEventListener("pointerdown", pause);
      removeEventListener("keyup", up);
      removeEventListener("keydown", down);
    };
  }, [ref, on, amount, delay, change]);
}
