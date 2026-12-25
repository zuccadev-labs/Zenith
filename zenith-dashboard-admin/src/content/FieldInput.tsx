/** One field of an entry, as the person who writes it sees it. */
import { useAtom, useAtomValue } from "jotai";
import { type ReactNode, useEffect, useState } from "react";
import {
  Alert,
  Button,
  CheckboxGroup,
  Combobox,
  type ComboboxOption,
  DateInput,
  Field as FieldBox,
  Input,
  NativeSelect,
  NumberInput,
  Switch,
  TagsInput,
  Textarea,
  useFieldControl,
  useFieldLabel,
} from "@zuccadev-labs/zuix/zui";
import { useDescribe } from "../i18n";
import { zenithAtom } from "../state";
import { useAction } from "@core/ui/use-action";
import { useFormat } from "../format";
import { useKnownFile } from "./files";
import { Face, MediaPicker, UploadZone } from "./Media";
import {
  allowsAtom,
  ENTRIES,
  entryPath,
  type Entry,
  type Field,
  type FileValue,
  knownFilesAtom,
  knownTitlesAtom,
  MEDIA,
  type MediaFile,
  nameOfField,
  titleOf,
  typesAtom,
} from "./model";
import { RichText } from "./RichText";
import { contentTexts } from "./texts";
import { useBytes } from "./show";

const FOUND = 20;

/** Chooses other entries by their title. */
function EntryPicker({ of, value, many, onChange }: {
  of: string;
  value: string[];
  many: boolean;
  onChange: (ids: string[]) => void;
}) {
  const t = contentTexts.useText();
  const zenith = useAtomValue(zenithAtom)!;
  const type = useAtomValue(typesAtom).data?.find((x) => x.name === of);
  const [titles, setTitles] = useAtom(knownTitlesAtom);
  const unknown = value.filter((id) => titles[id] === undefined).join(",");
  useEffect(() => {
    if (!unknown || !type) return;
    const gone = new AbortController();
    void Promise.all(unknown.split(",").map((id) =>
      zenith.call<Entry>(entryPath(id), { signal: gone.signal }).then(
        (e) => [id, titleOf(type, e.fields) || t("untitled")] as const,
        () => [id, null] as const,
      )
    )).then((all) => gone.signal.aborted || setTitles((now) => ({ ...now, ...Object.fromEntries(all) })));
    return () => gone.abort();
  }, [unknown, type, zenith, setTitles, t]);
  const chosen = value.map((id) => ({ value: id, label: titles[id] === undefined ? "…" : titles[id] ?? t("gone") }));
  const learn = (options: (ComboboxOption | null)[]) =>
    setTitles((now) => ({ ...now, ...Object.fromEntries(options.flatMap((o) => (o ? [[o.value, o.label]] : []))) }));
  const common = {
    selectedOptions: chosen,
    loadOptions: async (text: string, { signal }: { signal: AbortSignal }) => {
      const page = await zenith.call<{ results: Entry[] }>(ENTRIES, {
        query: { type: of, q: text.trim() || undefined, limit: FOUND },
        signal,
      });
      return page.results.map((e) => ({ value: e.objectId, label: titleOf(type, e.fields) || t("untitled") }));
    },
    placeholder: t("choose"),
    emptyText: t("noResults"),
  };
  return many
    ? (
      <Combobox
        {...common}
        multiple
        value={value}
        removeLabel={(name) => t("removeNamed", { name })}
        onValueChange={(ids, options) => {
          learn(options);
          onChange(ids);
        }}
      />
    )
    : (
      <Combobox
        {...common}
        clearable
        value={value[0] ?? null}
        onValueChange={(id, option) => {
          learn([option]);
          onChange(id ? [id] : []);
        }}
      />
    );
}

/** A file of the library. One for readers has to be open to them, and that is said before choosing it. */
function FileField({ value, open, onChange }: {
  value: FileValue | undefined;
  open: boolean;
  onChange: (value: FileValue | null) => void;
}) {
  const t = contentTexts.useText();
  const bytes = useBytes();
  const describe = useDescribe();
  const zenith = useAtomValue(zenithAtom)!;
  const { edit } = useAtomValue(allowsAtom);
  const [known, setKnown] = useAtom(knownFilesAtom);
  const label = useFieldLabel();
  const [choosing, setChoosing] = useState(false);
  const file = useKnownFile(value);
  const take = useAction(async (chosen: MediaFile) => {
    const ready = open && !chosen.public
      ? await zenith.call<MediaFile>(`${MEDIA}/${encodeURIComponent(chosen.name)}`, { method: "PUT", body: { public: true } })
      : chosen;
    setKnown({ ...known, [ready.name]: ready });
    setChoosing(false);
    onChange({ __type: "File", name: ready.name });
  });
  return (
    <div className="stack" role="group" aria-labelledby={label}>
      {value
        ? (
          <div className="chosen">
            {file ? <Face file={file} large /> : null}
            <div className="chosen__text">
              <span>{file ? file.title : file === null ? t("fileGone") : "…"}</span>
              {file ? <span className="quiet">{bytes(file.size)}</span> : null}
            </div>
          </div>
        )
        : null}
      {take.cause !== undefined ? <Alert tone="danger" role="alert">{describe(take.cause)}</Alert> : null}
      {edit
        ? (
          <>
            <div className="dash-row">
              <Button icon="photo" loading={take.busy} onClick={() => setChoosing(true)}>{t("fromLibrary")}</Button>
              {value ? <Button variant="ghost" onClick={() => onChange(null)}>{t("remove")}</Button> : null}
            </div>
            {value ? null : <UploadZone small open={open} onDone={([up]) => up && void take.start(up)} />}
          </>
        )
        : null}
      {choosing ? <MediaPicker onClose={() => setChoosing(false)} onChoose={(f) => void take.start(f)} /> : null}
    </div>
  );
}

function Rich(props: { value: unknown; onChange: (v: unknown) => void }) {
  const control = useFieldControl();
  const label = useFieldLabel();
  return <RichText {...props} labelledBy={label ?? ""} describedBy={control["aria-describedby"]} invalid={control.invalid} />;
}

/** "2026-12-25T10:30" on this device, of a moment. */
export const toLocal = (iso: unknown): string => {
  const d = new Date(String(iso ?? ""));
  return Number.isNaN(d.getTime()) ? "" : new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
export const fromLocal = (text: string): string | null => {
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export function FieldInput({ field, value, error, hint, open, onChange }: {
  field: Field;
  value: unknown;
  error?: string;
  /** What to know about this language. */
  hint?: string;
  /** Readers see it. */
  open: boolean;
  onChange: (value: unknown) => void;
}) {
  const t = contentTexts.useText();
  const { locale } = useFormat();
  const { edit } = useAtomValue(allowsAtom);
  const about = [field.description, field.private ? t("onlyTeam") : "", hint].filter(Boolean).join(" ") || undefined;
  const text = typeof value === "string" ? value : "";
  const box = (control: ReactNode, more?: string) => (
    <FieldBox label={nameOfField(field)} required={field.required} hint={[about, more].filter(Boolean).join(" ") || undefined} error={error}>
      {control}
    </FieldBox>
  );
  const write = (e: { target: { value: string } }) => onChange(e.target.value || null);
  switch (field.type) {
    case "String":
      return box(<Input value={text} maxLength={field.maxLength} autoComplete="off" onChange={write} />);
    case "Text":
      return box(<Textarea value={text} rows={4} maxLength={field.maxLength} onChange={write} />);
    case "RichText":
      return box(<Rich value={value} onChange={onChange} />);
    case "Number":
      return box(
        <NumberInput
          value={typeof value === "number" ? value : null}
          // It rounds what is typed to its step.
          step={1e-6}
          largeStep={1}
          locale={locale}
          controls="none"
          formatOptions={{ maximumFractionDigits: 6 }}
          onValueChange={onChange}
        />,
      );
    case "Boolean":
      return <Switch checked={value === true} disabled={!edit} description={about} onCheckedChange={onChange}>{nameOfField(field)}</Switch>;
    case "Date":
      return box(<DateInput type="date" value={text} onChange={write} />);
    case "DateTime":
      return box(<DateInput type="datetime-local" value={toLocal(value)} onChange={(e) => onChange(fromLocal(e.target.value))} />);
    case "Email":
      return box(<Input type="email" value={text} autoComplete="off" onChange={write} />);
    case "URL":
      return box(<Input type="url" value={text} autoComplete="off" placeholder="https://" onChange={write} />);
    case "Select":
      return box(
        <NativeSelect value={text} onChange={write} options={[{ value: "", label: t("choose") }, ...(field.options ?? [])]} />,
      );
    case "MultiSelect":
      return (
        <CheckboxGroup
          label={nameOfField(field)}
          description={about}
          error={error}
          invalid={!!error}
          options={field.options}
          value={Array.isArray(value) ? value as string[] : []}
          onValueChange={(v) => onChange(v.length ? v : null)}
        />
      );
    case "Array":
      return box(
        <TagsInput
          value={Array.isArray(value) ? value as string[] : []}
          delimiters={[]}
          addOnBlur
          maxLength={200}
          removeLabel={(name) => t("removeNamed", { name })}
          onValueChange={(v) => onChange(v.length ? v : null)}
        />,
        edit ? t("onePerLine") : undefined,
      );
    case "Pointer":
      return box(
        <EntryPicker of={field.targetClass ?? ""} many={false} value={text ? [text] : []} onChange={([id]) => onChange(id ?? null)} />,
      );
    case "Relation":
      return box(
        <EntryPicker
          of={field.targetClass ?? ""}
          many
          value={Array.isArray(value) ? value as string[] : []}
          onChange={(ids) => onChange(ids.length ? ids : null)}
        />,
      );
    case "File":
      return box(<FileField value={(value ?? undefined) as FileValue | undefined} open={open && !field.private} onChange={onChange} />);
    default:
      return (
        <section className="panel">
          <h3 className="step">{nameOfField(field)}</h3>
          <p className="quiet">{value === undefined ? t("emptyData") : t("otherData")}</p>
        </section>
      );
  }
}
