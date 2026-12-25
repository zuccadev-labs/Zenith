import { useAtomValue } from "jotai";
import { type ReactNode, useEffect } from "react";
import { appAtom } from "../state";

/** One area: its title, what can be done with all of it, and its content. */
export function Screen({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  const app = useAtomValue(appAtom);
  useTitle(title, app?.appName);
  return (
    <div className="screen">
      <header className="screen__head">
        <h1>{title}</h1>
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
