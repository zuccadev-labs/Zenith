import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { ActionBar, Button, useToast } from "@zuccadev-labs/zuix/zui";
import { coreTexts, describeError } from "@core/i18n/core";
import { pointer } from "@core/parse/types";
import { useAction } from "@core/ui/use-action";
import { texts } from "../../i18n";
import {
  appAtom,
  canWriteAtom,
  classNameAtom,
  dialogAtom,
  reloadRowsAtom,
  selectionAtom,
  viewAtom,
  zenithAtom,
} from "../../state";

export function SelectionBar() {
  const t = texts.useText();
  const c = coreTexts.useText();
  const { toast } = useToast();
  const [ids, select] = useAtom(selectionAtom);
  const className = useAtomValue(classNameAtom)!;
  const canWrite = useAtomValue(canWriteAtom);
  const app = useAtomValue(appAtom)!;
  const zenith = useAtomValue(zenithAtom)!;
  const { relation } = useAtomValue(viewAtom);
  const reload = useSetAtom(reloadRowsAtom);
  const open = useSetAtom(dialogAtom);
  const unlink = useAction(async () => {
    try {
      for (let i = 0; i < ids.length; i += 100) {
        await zenith.update(relation!.className, relation!.objectId, {
          [relation!.key]: {
            __op: "RemoveRelation",
            objects: ids.slice(i, i + 100).map((id) => pointer(className, id)),
          },
        });
      }
    } catch (e) {
      toast({ title: describeError(e, c), intent: "danger" });
      return;
    }
    toast({ title: t("removedFromRelation", { count: ids.length }), intent: "success" });
    select([]);
    reload();
  });
  return (
    <ActionBar
      open={ids.length > 0}
      position="inline"
      className="browser__selection"
      label={t("selectionActions")}
      count={t("selected", { count: ids.length })}
      onClose={() => select([])}
    >
      {canWrite && relation
        ? <Button size="sm" icon="link" loading={unlink.busy} onClick={() => void unlink.start()}>{t("removeFromRelation")}</Button>
        : null}
      {canWrite
        ? (
          <Button size="sm" icon="pencil-square" onClick={() => open({ kind: "setField", className, ids })}>
            {t("setField")}
          </Button>
        )
        : null}
      {app.preventDataExport
        ? null
        : (
          <Button size="sm" icon="arrow-down-tray" onClick={() => open({ kind: "export", ids })}>
            {t("export")}
          </Button>
        )}
      {canWrite
        ? (
          <Button size="sm" variant="danger" icon="trash" onClick={() => open({ kind: "deleteRows", className, ids })}>
            {t("delete")}
          </Button>
        )
        : null}
    </ActionBar>
  );
}
