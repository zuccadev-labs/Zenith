/** Icons only this dashboard uses, on top of the shared ones. `icons.test.ts` checks that none is missing. */
import "@core/ui/icons";
import { type IconDef, registerIcons } from "@zuccadev-labs/zuix/zicon/core";

const modules = import.meta.glob<Record<string, IconDef>>(
  "/node_modules/@zuccadev-labs/zuix-zicon/dist/esm/icons/{bold,briefcase,building-storefront,chat-bubble-bottom-text,credit-card,document-text,envelope,envelope-open,film,finger-print,home,identification,inbox-stack,italic,musical-note,newspaper,numbered-list,phone,photo,rectangle-stack,shopping-cart,ticket,trophy,truck,user-plus,queue-list}.js",
  { eager: true },
);
registerIcons(Object.values(modules).flatMap((m) => Object.values(m)));
