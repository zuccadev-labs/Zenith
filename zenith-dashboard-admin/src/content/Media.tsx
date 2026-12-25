/** The library as a grid of files, and the ways to put more in it. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { type ReactNode, useEffect, useState } from "react";
import { Alert, Field, FileUpload, Modal, NativeSelect, Pagination, useToast } from "@zuccadev-labs/zuix/zui";
import { Icon } from "@zuccadev-labs/zuix/zicon";
import { useDescribe } from "../i18n";
import { zenithAtom } from "../state";
import { Loaded } from "../ui/Loaded";
import { useAction } from "@core/ui/use-action";
import { Search } from "./ContentPage";
import { kindOf, upload, useFileUrl, whyNot } from "./files";
import { FILES, type MediaAtoms, mediaAtoms, type MediaFile } from "./model";
import { contentTexts } from "./texts";

const ICONS = { image: "photo", video: "film", audio: "musical-note", document: "document-text" } as const;

/** The picture itself, or what kind of file it is. */
export function Face({ file, large }: { file: MediaFile; large?: boolean }) {
  const url = useFileUrl()(file);
  const [broken, setBroken] = useState(false);
  const kind = kindOf(file.contentType);
  return kind === "image" && url && !broken
    ? <img className="face" data-large={large || undefined} src={url} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} />
    : <span className="face" data-large={large || undefined}><Icon name={ICONS[kind]} /></span>;
}

/** Uploads what the person chose, one after another, and says of each one that failed why. */
export function useUpload(open: boolean, onDone: (files: MediaFile[]) => void) {
  const t = contentTexts.useText();
  const describe = useDescribe();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const [failed, setFailed] = useState<string[]>([]);
  const task = useAction(async (files: File[]) => {
    setFailed([]);
    const done: MediaFile[] = [];
    const wrong: string[] = [];
    for (const file of files) {
      try {
        done.push(await upload(zenith, file, open));
      } catch (e) {
        const key = whyNot(e, t);
        wrong.push(key ? key.replace("{name}", file.name) : t("notUploaded", { name: file.name, why: describe(e) }));
      }
    }
    setFailed(wrong);
    if (done.length) {
      toast({ title: t("uploadedN", { n: done.length }), intent: "success" });
      onDone(done);
    }
  });
  return {
    busy: task.busy,
    start: (files: File[]) => void task.start(files),
    problems: failed.length
      ? <Alert tone="danger" role="alert">{failed.map((text) => <p key={text} className="tight">{text}</p>)}</Alert>
      : null,
  };
}

export function MediaGrid({ atoms, only, onChoose, chooseLabel, empty }: {
  atoms: MediaAtoms;
  /** Only files of this kind, with no choice of another. */
  only?: string;
  onChoose: (file: MediaFile) => void;
  chooseLabel: (name: string) => string;
  empty: ReactNode;
}) {
  const t = contentTexts.useText();
  const [view, setView] = useAtom(atoms.view);
  const list = useAtomValue(atoms.list);
  const reload = useSetAtom(atoms.list);
  const pages = Math.max(1, Math.ceil((list.data?.count ?? 0) / FILES));
  useEffect(() => {
    if (list.status === "ready" && view.page > pages) setView({ page: pages });
  }, [list.status, view.page, pages, setView]);
  return (
    <div className="stack">
      <search className="filters">
        <Search value={view.q} label={t("search")} onChange={(q) => setView({ q })} />
        {only ? null : (
          <Field label={t("kind")} layout="inline">
            <NativeSelect
              block={false}
              value={view.kind}
              onChange={(e) => setView({ kind: e.target.value })}
              options={[{ value: "", label: t("any") }, ...(["image", "video", "audio", "document"] as const).map((k) => ({ value: k, label: t(k) }))]}
            />
          </Field>
        )}
      </search>
      <Loaded of={list} reload={reload} rows={4}>
        {(page) =>
          page.count === 0
            ? view.q || view.kind ? <p className="quiet" role="status">{t("noMatches")}</p> : empty
            : (
              <>
                <ul className="library" aria-busy={list.status === "loading"}>
                  {page.results.map((file) => (
                    <li key={file.name}>
                      <button type="button" className="library__file" aria-label={chooseLabel(file.title)} onClick={() => onChoose(file)}>
                        <Face file={file} />
                        <span className="library__name">{file.title}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                {pages > 1
                  ? (
                    <Pagination
                      page={view.page}
                      pageCount={pages}
                      onPageChange={(n) => setView({ page: n })}
                      label={t("libraryPages")}
                      previousLabel={t("previous")}
                      nextLabel={t("next")}
                      pageLabel={(n) => t("pageN", { n })}
                    />
                  )
                  : null}
              </>
            )}
      </Loaded>
    </div>
  );
}

/** Chooses a file of the library in a window. */
export function MediaPicker({ onClose, onChoose }: { onClose: () => void; onChoose: (file: MediaFile) => void }) {
  const t = contentTexts.useText();
  const [atoms] = useState(mediaAtoms);
  return (
    <Modal open onOpenChange={(open) => open || onClose()} size="lg" fullScreen="compact" title={t("fromLibrary")}>
      <MediaGrid
        atoms={atoms}
        onChoose={onChoose}
        chooseLabel={(name) => t("chooseNamed", { name })}
        empty={<p className="quiet">{t("noFiles")}</p>}
      />
    </Modal>
  );
}

export function UploadZone({ open, multiple, onDone, small }: {
  open: boolean;
  multiple?: boolean;
  small?: boolean;
  onDone: (files: MediaFile[]) => void;
}) {
  const t = contentTexts.useText();
  const task = useUpload(open, onDone);
  return (
    <div className="stack">
      <FileUpload
        label={t(task.busy ? "uploading" : "dropHere")}
        hint={open ? t("willBePublic") : undefined}
        multiple={multiple}
        disabled={task.busy}
        size={small ? "md" : "lg"}
        icon="arrow-up-tray"
        onFiles={task.start}
      />
      {task.problems}
    </div>
  );
}
