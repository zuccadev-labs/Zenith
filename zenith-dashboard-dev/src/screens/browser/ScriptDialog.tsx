import { useSetAtom } from "jotai";
import { useEffect, useRef, useState } from "react";
import { CodeBlock, useToast } from "@zuccadev-labs/zuix/zui";
import { useAction } from "@core/ui/use-action";
import { type Dialog, dialogAtom, reloadRowsAtom, runScriptAtom } from "../../state";
import { tools } from "../../i18n/tools";
import { zen } from "../../i18n/zenith";
import { FormModal } from "./dialogs/FormModal";

/** Runs a script of the configuration on one row or on each of the chosen ones, one after another. */
export default function ScriptDialog({ dialog: { script, className, ids } }: { dialog: Extract<Dialog, { kind: "script" }> }) {
  const z = zen.useText();
  const t = tools.useText();
  const { toast } = useToast();
  const execute = useSetAtom(runScriptAtom);
  const reload = useSetAtom(reloadRowsAtom);
  const close = useSetAtom(dialogAtom);
  const [answer, setAnswer] = useState<string>();
  const run = useAction(async () => {
    const answers: unknown[] = [];
    try {
      for (const id of ids) answers.push(await execute(script, className, id));
    } finally {
      if (answers.length) {
        reload();
        toast({ title: z("scriptDone", { name: script.title, count: answers.length }), intent: "success" });
      }
    }
    const said = answers.filter((a) => a !== undefined && a !== null);
    if (!said.length) return close(null);
    setAnswer(JSON.stringify(ids.length === 1 ? said[0] : said, null, 2));
  });
  // Without `showConfirmationDialog` it starts at once, as in Parse Dashboard. This stays on screen for its answer.
  const started = useRef(false);
  useEffect(() => {
    if (script.showConfirmationDialog || started.current) return;
    started.current = true;
    void run.start();
  }, [script, run]);
  return (
    <FormModal
      size={answer ? "md" : "sm"}
      title={z("runScript", { name: script.title })}
      description={z("runScriptOn", { count: ids.length })}
      action={t("run")}
      danger={script.confirmationDialogStyle === "critical"}
      busy={run.busy}
      error={run.error}
      onSubmit={() => void run.start()}
    >
      {answer ? <div role="status"><CodeBlock label={t("result")} title={t("result")} code={answer} wrap maxHeight="20rem" /></div> : null}
    </FormModal>
  );
}
