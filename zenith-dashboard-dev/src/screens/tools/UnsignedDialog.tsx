import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Checkbox, CodeBlock } from "@zuccadev-labs/zuix/zui";
import { useAction } from "@core/ui/use-action";
import { dialogAtom, settingFailedAtom, trustAtom, unsignedAtom } from "../../state";
import { insight } from "../../i18n/insight";
import { FormModal } from "../browser/dialogs/FormModal";

const nameOf = (key: string, value: unknown): string => {
  const { name } = (value ?? {}) as { name?: unknown };
  return typeof name === "string" && name ? name : key;
};

/** What is in the settings' class and this dashboard did not write: an editor reads it, and says what is used. */
export default function UnsignedDialog() {
  const t = insight.useText();
  // As they were when it opened: what is saved is what was read.
  const now = useAtomValue(unsignedAtom);
  const [list] = useState(now);
  // None to begin with: each one is a choice.
  const [used, setUsed] = useState<readonly string[]>([]);
  const trust = useSetAtom(trustAtom);
  const failed = useSetAtom(settingFailedAtom);
  const close = useSetAtom(dialogAtom);
  const chosen = list.filter(([key]) => used.includes(key));
  const save = useAction(async () => {
    failed();
    if (await trust(chosen)) close(null);
    else throw new Error(t("settingFailed"));
  });
  return (
    <FormModal
      title={t("unsignedReviewTitle")}
      description={t("unsignedReviewHint")}
      action={t("unsignedUse")}
      busy={save.busy}
      error={save.error}
      disabled={!chosen.length}
      onSubmit={() => void save.start()}
    >
      {list.map(([key, value]) => (
        <div key={key} className="stack">
          <Checkbox
            checked={used.includes(key)}
            onCheckedChange={(on) => setUsed(on === true ? [...used, key] : used.filter((k) => k !== key))}
          >
            <span translate="no">{nameOf(key, value)}</span>
          </Checkbox>
          <CodeBlock code={JSON.stringify(value, null, 2)} language="json" label={nameOf(key, value)} maxHeight="12rem" wrap />
        </div>
      ))}
    </FormModal>
  );
}
