/** The library: every picture and document of the content, and what can be done with each. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Button, DescriptionList, EmptyState, Field, Input, Modal, useToast } from "@zuccadev-labs/zuix/zui";
import { ApiError } from "@core/api/client";
import { Ask } from "../books/Ask";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { Screen } from "../ui/Screen";
import { useQuickTask } from "../ui/use-task";
import { useFileUrl } from "./files";
import { Face, MediaGrid, UploadZone } from "./Media";
import { allowsAtom, knownFilesAtom, libraryAtoms, MEDIA, type MediaFile } from "./model";
import { useBytes } from "./show";
import { contentTexts } from "./texts";

function FileWindow({ file, onClose, onChange }: { file: MediaFile; onClose: () => void; onChange: () => void }) {
  const t = contentTexts.useText();
  const f = useFormat();
  const bytes = useBytes();
  const url = useFileUrl()(file);
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const setKnown = useSetAtom(knownFilesAtom);
  const { edit } = useAtomValue(allowsAtom);
  const [title, setTitle] = useState(file.title);
  const [deleting, setDeleting] = useState(false);
  const path = `${MEDIA}/${encodeURIComponent(file.name)}`;
  const rename = useQuickTask(async () => {
    const next = await zenith.call<MediaFile>(path, { method: "PUT", body: { title: title.trim() } });
    setKnown((now) => ({ ...now, [next.name]: next }));
    toast({ title: t("renamed"), intent: "success" });
    onChange();
  });
  if (deleting) {
    return (
      <Ask
        title={t("deleteTitle", { name: file.title })}
        hint={t("deleteFileHint")}
        action={t("delete")}
        danger
        onClose={() => setDeleting(false)}
        run={async () => {
          try {
            await zenith.call(path, { method: "DELETE" });
          } catch (e) {
            throw e instanceof ApiError && e.status === 409 ? new Error(t("fileInUse")) : e;
          }
          setKnown((now) => ({ ...now, [file.name]: null }));
          toast({ title: t("deleted", { name: file.title }), intent: "success" });
          onChange();
        }}
      />
    );
  }
  return (
    <Modal
      open
      onOpenChange={(open) => open || onClose()}
      title={file.title}
      footer={
        <div className="dash-row">
          {url ? <a className="z-link" href={url} target="_blank" rel="noopener">{t("openFile")}</a> : null}
          {edit ? <Button variant="danger" onClick={() => setDeleting(true)}>{t("delete")}</Button> : null}
        </div>
      }
    >
      <div className="stack">
        <Face file={file} large />
        {edit
          ? (
            <form
              className="note"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                if (title.trim() && title.trim() !== file.title) void rename.start();
              }}
            >
              <Field className="note__what" label={t("fileName")}>
                <Input name="title" value={title} maxLength={200} autoComplete="off" onChange={(e) => setTitle(e.target.value)} />
              </Field>
              <Button type="submit" loading={rename.busy} disabled={!title.trim() || title.trim() === file.title}>{t("rename")}</Button>
            </form>
          )
          : null}
        <DescriptionList
          items={[
            { key: "size", term: t("size"), description: bytes(file.size) },
            { key: "added", term: t("added"), description: f.day(file.createdAt) },
            { key: "who", term: t("whoOpens"), description: t(file.public ? "anyone" : "team") },
          ]}
        />
      </div>
    </Modal>
  );
}

export default function MediaPage() {
  const t = contentTexts.useText();
  const c = texts.useText();
  const { edit } = useAtomValue(allowsAtom);
  const reload = useSetAtom(libraryAtoms.list);
  const setView = useSetAtom(libraryAtoms.view);
  const [seen, setSeen] = useState<MediaFile | null>(null);
  return (
    <Screen wide title={c("media")}>
      <p className="prose">{t("libraryHint")}</p>
      {edit
        ? (
          <UploadZone
            small
            multiple
            open={false}
            onDone={() => {
              // The newest go first.
              setView({ q: "", kind: "" });
              reload();
            }}
          />
        )
        : null}
      <MediaGrid
        atoms={libraryAtoms}
        onChoose={setSeen}
        chooseLabel={(name) => t("openNamed", { name })}
        empty={<EmptyState icon="photo" headingLevel={2} title={t("noFiles")} description={edit ? t("noFilesHint") : undefined} />}
      />
      {seen
        ? (
          <FileWindow
            key={seen.name}
            file={seen}
            onClose={() => setSeen(null)}
            onChange={() => {
              setSeen(null);
              reload();
            }}
          />
        )
        : null}
    </Screen>
  );
}
