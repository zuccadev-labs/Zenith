import { useAtomValue, useSetAtom } from "jotai";
import { Button } from "@zuccadev-labs/zuix/zui";
import { AuthLayout } from "@zuccadev-labs/zuix/zout";
import { coreTexts } from "@core/i18n/core";
import { Brand } from "@core/ui/Brand";
import { PreferenceButtons } from "@core/ui/PreferenceButtons";
import { texts } from "../../i18n";
import { appAtom, signOutAtom } from "../../state";
import { useQuickTask } from "../../ui/use-task";
import { useTitle } from "../../ui/Screen";
import { TurnOn } from "./Codes";

/** The only screen for someone whose role asks for a second factor they do not have: Zenith refuses the rest. */
export default function SetUp() {
  const t = texts.useText();
  const c = coreTexts.useText();
  const signOut = useSetAtom(signOutAtom);
  const leave = useQuickTask(() => signOut());
  useTitle(t("setUpTitle"), useAtomValue(appAtom)?.appName);
  return (
    <AuthLayout
      brand={<Brand name="Zenith Admin" />}
      title={t("setUpTitle")}
      description={t("setUpHint")}
      footer={
        <span className="foot">
          <PreferenceButtons />
          <Button variant="ghost" size="sm" onClick={() => void leave.start()}>{c("signOut")}</Button>
        </span>
      }
    >
      <TurnOn done={() => void leave.start()} doneLabel={t("signInAgain")} />
    </AuthLayout>
  );
}
