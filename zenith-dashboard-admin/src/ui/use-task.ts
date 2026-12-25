import { useToast } from "@zuccadev-labs/zuix/zui";
import { useAction } from "@core/ui/use-action";
import { useDescribe } from "../i18n";

/** {@link useAction} with this dashboard's own words for what went wrong. */
export function useTask<A extends unknown[]>(run: (...args: A) => Promise<unknown>) {
  const action = useAction(run);
  const describe = useDescribe();
  return { ...action, error: action.cause === undefined ? undefined : describe(action.cause) };
}

/** The same for what has no place of its own on the screen: a failure is told in a notice. */
export function useQuickTask<A extends unknown[]>(run: (...args: A) => Promise<unknown>) {
  const { toast } = useToast();
  const describe = useDescribe();
  return useAction(async (...args: A) => {
    try {
      await run(...args);
    } catch (e) {
      toast({ title: describe(e), intent: "danger" });
    }
  });
}
