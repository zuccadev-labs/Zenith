import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { Button, Tooltip, useToast } from "@zuccadev-labs/zuix/zui";
import { coreTexts, describeError } from "@core/i18n/core";
import { sessionStateAtom } from "@core/state/session";
import { texts } from "../../i18n";
import { browsingAsAtom, canWriteAtom, dialogAtom, reloadRowsAtom, zenithAtom } from "../../state";

/** Through whose eyes the data is seen: everything with the app's credential, or only what one user may. */
export function Identity() {
  const t = texts.useText();
  const c = coreTexts.useText();
  const { toast } = useToast();
  const as = useAtomValue(browsingAsAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const zenith = useAtomValue(zenithAtom)!;
  const [state, setState] = useAtom(sessionStateAtom);
  const reload = useSetAtom(reloadRowsAtom);
  const open = useSetAtom(dialogAtom);
  const stop = async () => {
    try {
      await zenith.stopBrowsingAs();
      if (state.status === "signedIn") setState({ ...state, session: { ...state.session, browsingAs: null } });
      reload();
    } catch (e) {
      toast({ title: describeError(e, c), intent: "danger" });
    }
  };
  return as
    ? (
      <Tooltip content={t("browsingAsHint", { name: as.username })}>
        <Button className="identity" data-as="user" size="sm" icon="eye" iconRight="x-mark" onClick={() => void stop()}>
          <span className="dash-clip">{t("browsingAs", { name: as.username })}</span>
          <span className="sr-only">{t("stopBrowsingAs")}</span>
        </Button>
      </Tooltip>
    )
    : (
      <Tooltip content={t(canWrite ? "fullAccessHint" : "readOnlyHint")}>
        <Button
          className="identity"
          data-as={canWrite ? "master" : "reader"}
          size="sm"
          icon={canWrite ? "key" : "lock-closed"}
          onClick={() => open({ kind: "browseAs" })}
        >
          <span className="identity__text">{t(canWrite ? "fullAccess" : "readOnly")}</span>
        </Button>
      </Tooltip>
    );
}
