import type { ReactNode } from "react";
import { ErrorState, Skeleton } from "@zuccadev-labs/zuix/zui";
import { coreTexts } from "@core/i18n/core";
import type { Resource } from "@core/state/resource";
import { useDescribe } from "../i18n";

/** Something loaded, on its way, or the reason it is not here. */
export function Loaded<T>({ of, reload, rows = 3, children }: {
  of: Resource<T>;
  reload: () => void;
  rows?: number;
  children: (data: T) => ReactNode;
}) {
  const c = coreTexts.useText();
  const describe = useDescribe();
  if (of.status === "error") {
    return (
      <ErrorState
        title={c("loadFailed")}
        headingLevel={3}
        message={describe(of.error)}
        retryLabel={c("retry")}
        onRetry={reload}
      />
    );
  }
  return of.data === undefined ? <Skeleton pattern="list" rows={rows} /> : children(of.data);
}
