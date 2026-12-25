import { IconButton, Menu, type MenuEntry } from "@zuccadev-labs/zuix/zui";
import { tools } from "../i18n/tools";

/** What can be done with a row. */
export function RowMenu({ name, items }: { name: string; items: MenuEntry[] }) {
  const t = tools.useText();
  const label = t("actionsOf", { name });
  return <Menu label={label} items={items} trigger={<IconButton className="browser__more" size="sm" icon="ellipsis-horizontal" label={label} />} />;
}
