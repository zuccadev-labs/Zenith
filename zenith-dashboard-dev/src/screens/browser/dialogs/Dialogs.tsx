import { useAtomValue } from "jotai";
import { lazy } from "react";
import { dialogAtom } from "../../../state";
import { BrowseAsDialog } from "./BrowseAsDialog";
import { DeleteClassDialog, FieldsDialog, NewClassDialog, PurgeDialog } from "./class-dialogs";
import { ColumnsDialog } from "./ColumnsDialog";
import { IndexesDialog } from "./IndexesDialog";
import { ObjectDialog } from "./ObjectDialog";
import { PermissionsDialog } from "./PermissionsDialog";
import { DeleteRowsDialog, RelateDialog, SaveFilterDialog, SetFieldDialog, ValueDialog } from "./row-dialogs";
import { ExportDialog, ImportDialog } from "./transfer-dialogs";

const ToolDialogs = lazy(() => import("../../tools/ToolDialogs"));
const UnsignedDialog = lazy(() => import("../../tools/UnsignedDialog"));
const ScriptDialog = lazy(() => import("../ScriptDialog"));
const GraphDialog = lazy(() => import("../../graphs/GraphDialog"));
const ViewDialog = lazy(() => import("../../views/ViewDialog"));
const ZenithDialogs = lazy(() => import("../../zenith/ZenithDialogs"));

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
    case "indexes":
      return <IndexesDialog />;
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
    case undefined:
      return null;
    case "confirm":
    case "secret":
    case "apiKey":
    case "rotateKey":
    case "endpoint":
    case "deliveries":
    case "rule":
    case "ruleRuns":
    case "tryRule":
    case "flag":
    case "tryFlag":
    case "device":
    case "erasePerson":
    case "segment":
    case "segmentPeople":
    case "customObject":
    case "customField":
    case "tenant":
    case "members":
    case "deleteTenant":
    case "license":
      return <ZenithDialogs dialog={dialog} />;
    case "script":
      return <ScriptDialog dialog={dialog} />;
    case "unsigned":
      return <UnsignedDialog />;
    case "view":
      return <ViewDialog dialog={dialog} />;
    case "graph":
      return <GraphDialog dialog={dialog} />;
    default:
      return <ToolDialogs dialog={dialog!} />;
  }
}
