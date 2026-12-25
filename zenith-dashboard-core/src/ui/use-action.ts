import { useCallback, useRef, useState } from "react";
import { coreTexts, describeError } from "../i18n/core";

/** One operation at a time, with what the button and the message under it need. */
export function useAction<A extends unknown[]>(run: (...args: A) => Promise<unknown>) {
  const t = coreTexts.useText();
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const busy = useRef(false);
  const latest = useRef(run);
  latest.current = run;
  const start = useCallback(async (...args: A): Promise<boolean> => {
    if (busy.current) return false;
    busy.current = true;
    setState({ busy: true });
    try {
      await latest.current(...args);
      setState({ busy: false });
      return true;
    } catch (error) {
      setState({ busy: false, error });
      return false;
    } finally {
      busy.current = false;
    }
  }, []);
  const clear = useCallback(() => setState((s) => (s.error ? { busy: s.busy } : s)), []);
  return {
    start,
    clear,
    busy: state.busy,
    cause: state.error,
    error: state.error === undefined ? undefined : describeError(state.error, t),
  };
}
