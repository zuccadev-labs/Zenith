/** Only the icons the screens and zuix's own components use: the full set is over 500 kB. `icons.test.ts` checks that none is missing. */
import { type IconDef, registerIcons } from "@zuccadev-labs/zuix/zicon/core";

const modules = import.meta.glob<Record<string, IconDef>>(
  "/node_modules/@zuccadev-labs/zuix-zicon/dist/esm/icons/{adjustments-horizontal,archive-box,arrow-down,arrow-down-tray,arrow-left,arrow-left-start-on-rectangle,arrow-path,arrow-refresh,arrow-right,arrow-top-right-on-square,arrow-up,arrow-up-right,arrow-up-tray,arrows-right-left,arrows-up-down,bars-2,bars-3,bell,bolt,bookmark,building-office,calendar,calendar-days,chart-bar,chat-bubble-left-right,check,check-circle,chevron-double-left,chevron-double-right,chevron-down,chevron-down-small,chevron-left,chevron-right,chevron-right-small,chevron-up,chevron-up-down,circle-stack,clipboard,clock,command-line,computer-desktop,copy,cpu-chip,cube,document,document-duplicate,ellipsis-horizontal,ellipsis-vertical,exclamation-circle,exclamation-triangle,eye,eye-slash,folder,funnel,information-circle,key,language,link,list-bullet,lock-closed,magnifying-glass,map-pin,minus,moon,no-circle,paper-airplane,paper-clip,pause,pencil,pencil-square,photo,play,plus,power,puzzle-piece,question-mark-circle,server-stack,shield-check,signal,squares-2x2,sun,swatch,table-cells,trash,user,user-circle,user-group,users,view-columns,wrench,x-circle,x-mark}.js",
  { eager: true },
);
registerIcons(Object.values(modules).flatMap((m) => Object.values(m)));
