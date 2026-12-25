import { useAtomValue } from "jotai";
import { dialogAtom } from "../../../state";
import { BrowseAsDialog } from "./BrowseAsDialog";
import { DeleteClassDialog, FieldsDialog, NewClassDialog, PurgeDialog } from "./class-dialogs";
import { ColumnsDialog } from "./ColumnsDialog";
import { ObjectDialog } from "./ObjectDialog";
import { PermissionsDialog } from "./PermissionsDialog";
import { DeleteRowsDialog, RelateDialog, SaveFilterDialog, SetFieldDialog, ValueDialog } from "./row-dialogs";
import { ExportDialog, ImportDialog } from "./transfer-dialogs";

/** Draws whichever dialog the state asks for. */
export default function Dialogs() {
  const dialog = useAtomValue(dialogAtom);
  switch (dialog?.kind) {
    case "object":
      return <ObjectDialog dialog={dialog} />;
    case "value":
      return <ValueDialog dialog={dialog} />;
    case "deleteRows":
      return <DeleteRowsDialog dialog={dialog} />;
    case "setField":
      return <SetFieldDialog dialog={dialog} />;
    case "relate":
      return <RelateDialog />;
    case "columns":
      return <ColumnsDialog />;
    case "saveFilter":
      return <SaveFilterDialog />;
    case "newClass":
      return <NewClassDialog />;
    case "fields":
      return <FieldsDialog />;
    case "permissions":
      return <PermissionsDialog />;
    case "export":
      return <ExportDialog dialog={dialog} />;
    case "import":
      return <ImportDialog />;
    case "purge":
      return <PurgeDialog />;
    case "deleteClass":
      return <DeleteClassDialog />;
    case "browseAs":
      return <BrowseAsDialog />;
    default:
      return null;
  }
}
