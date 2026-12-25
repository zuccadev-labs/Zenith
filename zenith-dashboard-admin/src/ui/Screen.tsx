import { useAtomValue } from "jotai";
import { type ReactNode, useEffect } from "react";
import { appAtom } from "../state";

/** One area: its title, what can be done with all of it, and its content. */
export function Screen({ title, above, beside, actions, wide, children }: {
  title: string;
  /** The way back to where this belongs. */
  above?: ReactNode;
  beside?: ReactNode;
  actions?: ReactNode;
  /** For lists: all the room there is. */
  wide?: boolean;
  children: ReactNode;
}) {
  const app = useAtomValue(appAtom);
  useTitle(title, app?.appName);
  return (
    <div className="screen" data-wide={wide || undefined}>
      <header className="screen__head">
        <div className="screen__title">
          {above ? <nav>{above}</nav> : null}
          <span className="dash-row"><h1>{title}</h1>{beside}</span>
        </div>
        {actions}
      </header>
      {children}
    </div>
  );
}

export function useTitle(...parts: (string | undefined)[]): void {
  const title = [...new Set(parts.filter(Boolean)), "Zenith Admin"].join(" – ");
  useEffect(() => {
    document.title = title;
  }, [title]);
}
