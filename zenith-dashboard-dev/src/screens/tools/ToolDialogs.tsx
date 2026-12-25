import type { Dialog } from "../../state";
import {
  AudienceDialog,
  ConfigParamDialog,
  DeleteAudienceDialog,
  DeleteHookDialog,
  DeleteParamDialog,
  DeleteScheduleDialog,
  HookDialog,
  RunFunctionDialog,
  RunJobDialog,
  ScheduleDialog,
  SessionsDialog,
} from "./dialogs";

/** The dialogs of the sections that are not the class browser. */
export default function ToolDialogs({ dialog }: { dialog: Dialog }) {
  switch (dialog.kind) {
    case "runFunction":
      return <RunFunctionDialog dialog={dialog} />;
    case "runJob":
      return <RunJobDialog dialog={dialog} />;
    case "hook":
      return <HookDialog dialog={dialog} />;
    case "deleteHook":
      return <DeleteHookDialog dialog={dialog} />;
    case "schedule":
      return <ScheduleDialog dialog={dialog} />;
    case "deleteSchedule":
      return <DeleteScheduleDialog dialog={dialog} />;
    case "configParam":
      return <ConfigParamDialog dialog={dialog} />;
    case "deleteParam":
      return <DeleteParamDialog dialog={dialog} />;
    case "audience":
      return <AudienceDialog dialog={dialog} />;
    case "deleteAudience":
      return <DeleteAudienceDialog dialog={dialog} />;
    case "sessions":
      return <SessionsDialog dialog={dialog} />;
    default:
      return null;
  }
}
