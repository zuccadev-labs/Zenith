import { createContext, type ReactNode } from "react";

/** The button that opens the sidebar when it does not fit: each screen puts it in its header. */
export const ShellMenuContext = createContext<ReactNode>(null);
