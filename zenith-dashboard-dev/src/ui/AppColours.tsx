import type { CSSProperties } from "react";
import type { AppInfo } from "@core/api/client";

/** The colours the configuration gives an app, to tell it from the others. */
export function AppColours({ app }: { app: Pick<AppInfo, "primaryBackgroundColor" | "secondaryBackgroundColor"> }) {
  const { primaryBackgroundColor: first, secondaryBackgroundColor: second } = app;
  if (!first && !second) return null;
  return <span className="app-colours" aria-hidden="true" style={{ "--app-first": first ?? second, "--app-second": second ?? first } as CSSProperties} />;
}
