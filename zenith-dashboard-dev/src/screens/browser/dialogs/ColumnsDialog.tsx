import { useAtom, useSetAtom } from "jotai";
import { Button, Checkbox, IconButton, Modal } from "@zuccadev-labs/zuix/zui";
import { texts } from "../../../i18n";
import { columnsAtom, dialogAtom } from "../../../state";

/** Which columns show and in which order. They can also be dragged in the table; here it is done with the keyboard. */
export function ColumnsDialog() {
  const t = texts.useText();
  const [columns, setColumns] = useAtom(columnsAtom);
  const close = useSetAtom(dialogAtom);
  const move = (from: number, to: number) => {
    const next = [...columns];
    next.splice(to, 0, ...next.splice(from, 1));
    setColumns(next);
  };
  const visible = columns.filter((c) => c.visible).length;
  return (
    <Modal
      open
      onOpenChange={(open) => !open && close(null)}
      title={t("columns")}
      description={t("columnsHint")}
      footer={
        <>
          <Button onClick={() => setColumns(null)}>{t("resetColumns")}</Button>
          <Button variant="primary" onClick={() => close(null)}>{t("done")}</Button>
        </>
      }
    >
      <div className="dash-row">
        <Button size="sm" variant="ghost" onClick={() => setColumns(columns.map((c) => ({ ...c, visible: true })))}>
          {t("showAll")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setColumns(columns.map((c) => ({ ...c, visible: c.name === "objectId" })))}
        >
          {t("hideAll")}
        </Button>
      </div>
      <ul className="columns">
        {columns.map((c, i) => (
          <li key={c.name}>
            <Checkbox
              checked={c.visible}
              disabled={c.visible && visible === 1}
              onCheckedChange={(on) => setColumns(columns.map((x) => (x === c ? { ...x, visible: on === true } : x)))}
            >
              <span translate="no">{c.name}</span>
            </Checkbox>
            <span className="grow" />
            <IconButton size="sm" icon="chevron-up" label={t("moveUp", { name: c.name })} disabled={i === 0} onClick={() => move(i, i - 1)} />
            <IconButton size="sm" icon="chevron-down" label={t("moveDown", { name: c.name })} disabled={i === columns.length - 1} onClick={() => move(i, i + 1)} />
          </li>
        ))}
      </ul>
    </Modal>
  );
}
