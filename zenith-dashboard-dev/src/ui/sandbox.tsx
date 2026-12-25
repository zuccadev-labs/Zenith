import { type ReactNode, useEffect, useRef, useState } from "react";
import type { FromSandbox, ToSandbox } from "../../console/protocol";

/** The address of the page that may evaluate code: an origin of its own, without network. */
export const sandboxUrl = (): string => new URL("js-console.html", document.baseURI).href;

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
  const turn = useRef(0);
  const [allowed, setAllowed] = useState<readonly string[]>([]);
  const asked = useRef<string[]>([]);
  useEffect(() => {
    if (!needed) return;
    const hear = (event: MessageEvent<FromSandbox>) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const m = event.data;
      // It answers nothing else: a validator that asks for data waits for ever.
      if (m.type !== "done" || !m.ok || !m.text) return;
      const { turn: of, passed } = JSON.parse(m.text) as { turn: number; passed: boolean[] };
      if (of === turn.current) setAllowed(asked.current.filter((_, i) => passed[i] === true));
    };
    addEventListener("message", hear);
    return () => removeEventListener("message", hear);
  }, [needed]);
  return {
    frame: needed
      ? <iframe ref={frame} className="sr-only" title="" tabIndex={-1} aria-hidden sandbox="allow-scripts" src={sandboxUrl()} />
      : null,
    check(validators, value) {
      turn.current++;
      asked.current = validators;
      setAllowed([]);
      if (!validators.length) return;
      const each = validators.map((v) => `() => (${v}\n)(value)`).join(", ");
      const code = `const value = Parse._decode(null, ${JSON.stringify(value ?? null)});
const passed = [${each}].map((f) => { try { return !!f(); } catch { return false; } });
return JSON.stringify({ turn: ${turn.current}, passed });`;
      frame.current?.contentWindow?.postMessage({ type: "run", code } satisfies ToSandbox, "*");
    },
    allows: (validator) => allowed.includes(validator),
  };
}
