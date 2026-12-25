/** Icons only this dashboard uses, on top of the shared ones. `icons.test.ts` checks that none is missing. */
import "@core/ui/icons";
import { type IconDef, registerIcons } from "@zuccadev-labs/zuix/zicon/core";

const modules = import.meta.glob<Record<string, IconDef>>(
  "/node_modules/@zuccadev-labs/zuix-zicon/dist/esm/icons/{briefcase,document-text,envelope,envelope-open,finger-print,home,identification,numbered-list,phone,shopping-cart,trophy,truck,user-plus}.js",
  { eager: true },
);
registerIcons(Object.values(modules).flatMap((m) => Object.values(m)));
