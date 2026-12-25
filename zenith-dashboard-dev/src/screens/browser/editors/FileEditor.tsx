import { useAtomValue } from "jotai";
import { useState } from "react";
import { Button, FileUpload } from "@zuccadev-labs/zuix/zui";
import type { ParseFile } from "@core/parse/types";
import { fileLabel } from "@core/parse/values";
import { useAction } from "@core/ui/use-action";
import { texts } from "../../../i18n";
import { zenithAtom } from "../../../state";

const IMAGE = /\.(png|jpe?g|gif|webp|avif)$/i;

export function FileEditor({ value, onChange, onBusy }: {
  value: ParseFile | null;
  onChange: (file: ParseFile | null) => void;
  onBusy: (busy: boolean) => void;
}) {
  const t = texts.useText();
  const zenith = useAtomValue(zenithAtom)!;
  const [broken, setBroken] = useState("");
  const upload = useAction(async (file: File) => {
    onBusy(true);
    try {
      onChange(await zenith.upload(file));
    } finally {
      onBusy(false);
    }
  });
  return (
    <div className="file">
      {value
        ? (
          <div className="file__now">
            {IMAGE.test(value.name) && broken !== value.name
              ? <img src={zenith.fileUrl(value.name)} alt="" width={64} height={64} onError={() => setBroken(value.name)} />
              : null}
            <a href={zenith.fileUrl(value.name)} target="_blank" rel="noreferrer" className="dash-clip">
              {fileLabel(value.name)}
            </a>
            <Button size="sm" variant="ghost" onClick={() => onChange(null)}>{t("remove")}</Button>
          </div>
        )
        : null}
      <FileUpload
        label={upload.busy ? t("uploading") : t(value ? "replaceFile" : "chooseFile")}
        disabled={upload.busy}
        invalid={!!upload.error}
        onFiles={([file]) => file && void upload.start(file)}
      />
      {upload.error ? <p className="picker__error" role="alert">{upload.error}</p> : null}
    </div>
  );
}
