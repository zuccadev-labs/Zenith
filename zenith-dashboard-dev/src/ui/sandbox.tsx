import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { FromSandbox, ToSandbox } from "../../console/protocol";

/** The address of the page that may evaluate code: an origin of its own, without network. */
export const sandboxUrl = (): string => new URL("js-console.html", document.baseURI).href;

/** How long a validator may think. One that takes longer says no, and its frame is made again for the others. */
const PATIENCE = 1000;

/**
 * The `validator` functions of the scripts, asked about one value at a time. They are text in the operator's
 * configuration, so they run in the console's sandbox: this page never evaluates code. Until one answers, no.
 */
export function useValidators(needed: boolean): {
  frame: ReactNode;
  check: (validators: string[], value: unknown) => void;
  allows: (validator: string) => boolean;
} {
  const frame = useRef<HTMLIFrameElement>(null);
  const [life, setLife] = useState(0);
  const [allowed, setAllowed] = useState<readonly string[]>([]);
  /** One question at a time, so that a slow one is known and only it is given up. */
  const now = useRef({ ready: false, turn: 0, waiting: [] as { validator: string; value: unknown }[], asked: "", timer: 0 });
  const next = useCallback(() => {
    const s = now.current;
    if (!s.ready || s.timer) return;
    const one = s.waiting.shift();
    if (!one) return;
    s.asked = one.validator;
    s.turn++;
    const code = `const value = Parse._decode(null, ${JSON.stringify(one.value ?? null)});
let passed = false;
try { passed = !!(${one.validator}\n)(value); } catch { /* No. */ }
return JSON.stringify({ turn: ${s.turn}, passed });`;
    frame.current?.contentWindow?.postMessage({ type: "run", code } satisfies ToSandbox, "*");
    s.timer = setTimeout(() => {
      s.timer = 0;
      s.ready = false;
      setLife((n) => n + 1);
    }, PATIENCE) as unknown as number;
  }, []);
  useEffect(() => {
    if (!needed) return;
    const s = now.current;
    const hear = (event: MessageEvent<FromSandbox>) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const m = event.data;
      if (m.type === "ready") s.ready = true;
      // It answers nothing else: a validator that asks for data gets no answer, and its time runs out.
      else if (m.type === "done" && s.timer) {
        const said = m.ok && m.text ? JSON.parse(m.text) as { turn: number; passed: boolean } : { turn: s.turn, passed: false };
        if (said.turn !== s.turn) return;
        clearTimeout(s.timer);
        s.timer = 0;
        const { asked } = s;
        if (said.passed && asked) setAllowed((all) => [...all, asked]);
      } else return;
      next();
    };
    addEventListener("message", hear);
    return () => {
      removeEventListener("message", hear);
      clearTimeout(s.timer);
      s.timer = 0;
      s.ready = false;
    };
  }, [needed, next]);
  return {
    frame: needed
      ? <iframe key={life} ref={frame} className="sr-only" title="" tabIndex={-1} aria-hidden sandbox="allow-scripts" src={sandboxUrl()} />
      : null,
    check(validators, value) {
      // An answer on its way is about another value.
      now.current.asked = "";
      now.current.waiting = [...new Set(validators)].map((validator) => ({ validator, value }));
      setAllowed([]);
      next();
    },
    allows: (validator) => allowed.includes(validator),
  };
}
