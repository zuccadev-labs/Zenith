/** One entry: what it says on one side, and on the other where it stands and what can be done with it. */
import { atom, useAtomValue, useSetAtom, useStore } from "jotai";
import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Button,
  Checkbox,
  ConfirmDialog,
  CopyButton,
  DateInput,
  Field,
  Input,
  Item,
  ItemGroup,
  NativeSelect,
  SegmentedControl,
  useToast,
} from "@zuccadev-labs/zuix/zui";
import { resourceAtom } from "@core/state/resource";
import { Ask } from "../books/Ask";
import { texts } from "../i18n";
import { ownerOf, zenithAtom } from "../state";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useLinks } from "../ui/links";
import { useQuickTask } from "../ui/use-task";
import { FieldInput, fromLocal, toLocal } from "./FieldInput";
import {
  allowsAtom,
  anyEditAtom,
  carryAtom,
  type ContentType,
  type Edit,
  editAtom,
  ENTRIES,
  type Entry,
  entryAtom,
  entryPath,
  isConflict,
  isTaken,
  loadedEntryAtom,
  nameOfType,
  placeAtom,
  problemsOf,
  settleAtom,
  SLUG,
  titleOf,
  typesAtom,
  valueIn,
  withEdit,
  writeAtom,
  writeSlugAtom,
} from "./model";
import { StatusBadge, useLanguage, useMoment, whoOf } from "./show";
import { contentTexts } from "./texts";

type Change = (step: string, body?: Record<string, unknown>, method?: string) => Promise<Entry>;
interface Version {
  version: number;
  publishedAt: string;
  publishedBy: string | null;
  live: boolean;
}
const VERSIONS = 5;
const shownVersions = atom(VERSIONS);
const versionsAtom = resourceAtom<{ results: Version[]; names?: Record<string, string> }>((get, signal) => {
  const entry = get(entryAtom);
  return entry
    ? get(zenithAtom)?.call(entryPath(entry.objectId, "/versions"), { query: { limit: get(shownVersions) + 1 }, signal })
    : undefined;
}, (get) => `${ownerOf(get)}\0${get(entryAtom)?.objectId}`);

function Versions({ onRestore }: { onRestore: (v: Version) => void }) {
  const t = contentTexts.useText();
  const moment = useMoment();
  const { edit } = useAtomValue(allowsAtom);
  const list = useAtomValue(versionsAtom);
  const reload = useSetAtom(versionsAtom);
  const shown = useAtomValue(shownVersions);
  const show = useSetAtom(shownVersions);
  useEffect(() => () => show(VERSIONS), [show]);
  return (
    <section className="panel">
      <h2>{t("versions")}</h2>
      <Loaded of={list} reload={reload} rows={2}>
        {({ results, names }) =>
          results.length === 0 ? <p className="quiet">{t("noVersions")}</p> : (
            <>
              <ItemGroup divided aria-label={t("versions")}>
                {results.slice(0, shown).map((v) => {
                  const when = moment(v.publishedAt);
                  const who = whoOf(v.publishedBy, names, t);
                  return (
                    <Item
                      key={v.version}
                      size="sm"
                      title={when}
                      description={[who && t("versionBy", { who }), v.live && t("nowOut")].filter(Boolean).join(". ") || undefined}
                      actions={edit
                        ? <Button size="sm" variant="ghost" aria-label={t("restoreNamed", { when })} onClick={() => onRestore(v)}>{t("restore")}</Button>
                        : undefined}
                    />
                  );
                })}
              </ItemGroup>
              {results.length > shown ? <Button variant="ghost" onClick={() => show(shown + 20)}>{t("moreVersions")}</Button> : null}
            </>
          )}
      </Loaded>
    </section>
  );
}

function ScheduleAsk({ entry, change, onClose }: { entry: Entry; change: Change; onClose: () => void }) {
  const t = contentTexts.useText();
  const { toast } = useToast();
  const [out, setOut] = useState(toLocal(entry.publishAt));
  const [down, setDown] = useState(toLocal(entry.unpublishAt));
  const [tried, setTried] = useState(false);
  const now = toLocal(new Date().toISOString());
  const badOut = out && out !== toLocal(entry.publishAt) && out <= now ? t("badDate") : undefined;
  const badDown = !down
    ? undefined
    : down <= now
    ? t("badDate")
    : out && down <= out
    ? t("badOrder")
    : !out && !entry.publishedAt
    ? t("notOut")
    : undefined;
  return (
    <Ask
      title={t("schedule")}
      hint={t("scheduleHint")}
      action={t("schedule")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (badOut || badDown) return;
        await change("/schedule", { publishAt: out ? fromLocal(out) : null, unpublishAt: down ? fromLocal(down) : null });
        toast({ title: t("datesSaved"), intent: "success" });
        onClose();
      }}
    >
      <Field label={t("publishOn")} hint={t("dateHint")} error={tried ? badOut : undefined}>
        <DateInput type="datetime-local" name="publishAt" value={out} onChange={(e) => setOut(e.target.value)} />
      </Field>
      <Field label={t("takeDownOn")} hint={t("dateHint")} error={tried ? badDown : undefined}>
        <DateInput type="datetime-local" name="unpublishAt" value={down} onChange={(e) => setDown(e.target.value)} />
      </Field>
    </Ask>
  );
}

function PreviewAsk({ id, onClose }: { id: string; onClose: () => void }) {
  const t = contentTexts.useText();
  const moment = useMoment();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const [days, setDays] = useState(7);
  const [cancel, setCancel] = useState(false);
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  return (
    <Ask
      title={t("preview")}
      hint={t("previewHint")}
      action={t("createLink")}
      onClose={onClose}
      run={async () => {
        if (cancel) {
          await zenith.call(entryPath(id, "/preview-link"), { method: "DELETE" });
          setCancel(false);
          toast({ title: t("linksCancelled"), intent: "success" });
        }
        setLink(await zenith.call(entryPath(id, "/preview-link"), { method: "POST", body: { expiresIn: days * 86_400 } }));
      }}
    >
      <Field label={t("worksFor")}>
        <NativeSelect
          value={String(days)}
          onChange={(e) => setDays(Number(e.target.value))}
          options={[1, 7, 30].map((n) => ({ value: String(n), label: t("days", { n }) }))}
        />
      </Field>
      <Checkbox checked={cancel} onCheckedChange={(on) => setCancel(on === true)}>{t("cancelLinks")}</Checkbox>
      {link
        ? (
          <Field label={t("linkUntil", { when: moment(link.expiresAt) })}>
            <span className="copy">
              <Input readOnly value={link.url} autoFocus onFocus={(e) => e.currentTarget.select()} />
              <CopyButton value={link.url} label={t("copy")} />
            </span>
          </Field>
        )
        : null}
    </Ask>
  );
}

type Open = { kind: "schedule" | "preview" | "takeDown" | "delete" | "discard" | "conflict" } | { kind: "restore"; version: Version };

function Editor({ type, entry }: { type: ContentType; entry: Entry | null }) {
  const t = contentTexts.useText();
  const c = texts.useText();
  const links = useLinks();
  const moment = useMoment();
  const language = useLanguage();
  const { toast } = useToast();
  const store = useStore();
  const zenith = useAtomValue(zenithAtom)!;
  const allows = useAtomValue(allowsAtom);
  const edit = useAtomValue(editAtom);
  const setEdit = useSetAtom(editAtom);
  const write = useSetAtom(writeAtom);
  const writeSlug = useSetAtom(writeSlugAtom);
  const settle = useSetAtom(settleAtom);
  const carry = useSetAtom(carryAtom);
  const setEntry = useSetAtom(entryAtom);
  const reloadVersions = useSetAtom(versionsAtom);
  const [locale, setLocale] = useState(type.defaultLocale);
  const [tried, setTried] = useState<"save" | "publish" | null>(null);
  const [taken, setTaken] = useState(false);
  const [open, setOpen] = useState<Open | null>(null);
  /** Goes up when the text changes from outside, for what keeps its own copy of it. */
  const [turn, setTurn] = useState(0);
  const [look, setLook] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (look) form.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid] button')?.focus();
  }, [look]);

  const now = withEdit(type, entry, edit);
  const name = titleOf(type, now.fields) || (entry ? t("untitled") : t("newOf", { type: nameOfType(type) }));
  const problems = tried ? problemsOf(type, now, tried === "publish") : [];
  const errorOf = (field: string, of: string) => {
    const found = problems.find((p) => p.field === field && p.locale === of);
    return found ? t(found.problem) : undefined;
  };
  const list = "content";

  /** A change of an entry somebody else has changed meanwhile asks what to do instead of failing. */
  const guarded = async (run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (e) {
      if (!isConflict(e)) throw e;
      setOpen({ kind: "conflict" });
    }
  };
  const change = async (of: Entry, step: string, body: Record<string, unknown> = {}, method = "POST"): Promise<Entry> => {
    const next = await zenith.call<Entry>(entryPath(of.objectId, step), { method, body: { ...body, rev: of.rev } });
    setEntry(next);
    return next;
  };
  /** Saves what was written. Nothing if it is wrong: the field says why. */
  const save = async (toPublish: boolean): Promise<Entry | null> => {
    setTaken(false);
    const sent: Edit = store.get(editAtom) ?? { fields: {}, slug: {} };
    const wrong = problemsOf(type, withEdit(type, entry, sent), toPublish);
    if (wrong.length) {
      setTried(toPublish ? "publish" : "save");
      if (!wrong.some((p) => p.locale === locale)) setLocale(wrong[0]!.locale);
      setLook((n) => n + 1);
      return null;
    }
    setTried(null);
    try {
      if (!entry) {
        const made = await zenith.call<Entry>(ENTRIES, { method: "POST", body: { type: type.name, ...sent } });
        settle(sent);
        return made;
      }
      if (!store.get(editAtom)) return entry;
      const next = await change(entry, "", { ...sent }, "PUT");
      settle(sent);
      return next;
    } catch (e) {
      if (!isTaken(e)) throw e;
      if (type.singleton) toast({ title: t("onlyOne"), intent: "danger" });
      else setTaken(true);
      return null;
    }
  };
  /** A new entry has its own address from the first time it is saved. */
  const arrive = (saved: Entry) => {
    if (entry) return;
    carry(saved.objectId);
    links.go(`content/${encodeURIComponent(saved.objectId)}`, true);
  };
  const saving = useQuickTask(() =>
    guarded(async () => {
      const saved = await save(false);
      if (!saved) return;
      toast({ title: t("saved"), intent: "success" });
      arrive(saved);
    })
  );
  const publishing = useQuickTask(() =>
    guarded(async () => {
      const saved = await save(true);
      if (!saved) return;
      try {
        await change(saved, "/publish");
        toast({ title: t("publishedNow"), intent: "success" });
        reloadVersions();
      } finally {
        arrive(saved);
      }
    })
  );
  const removing = useQuickTask(async () => {
    await zenith.call(entryPath(entry!.objectId), { method: "DELETE" });
    setEdit(null);
    toast({ title: t("deleted", { name }), intent: "success" });
    links.go(list);
  });
  const step = (run: () => Promise<unknown>, done: string) =>
    guarded(async () => {
      await run();
      toast({ title: done, intent: "success" });
      setOpen(null);
    });
  const reset = () => {
    setEdit(null);
    setTried(null);
    setTaken(false);
    setTurn((n) => n + 1);
    setOpen(null);
  };
  const busy = saving.busy || publishing.busy;
  const addressed = type.slug;
  const localized = type.locales.length > 1 && (addressed || type.fields.some((f) => f.localized));

  return (
    <Screen
      wide
      title={name}
      above={<a className="z-link" {...links.to(list)}>{c("content")}</a>}
      beside={entry ? <StatusBadge status={entry.status} /> : undefined}
    >
      <div className="record entry">
        <form
          ref={form}
          className="record__main"
          noValidate
          aria-label={name}
          onSubmit={(e) => {
            e.preventDefault();
            if (allows.edit) void saving.start();
          }}
        >
          {localized
            ? (
              <SegmentedControl
                label={t("language")}
                value={locale}
                onValueChange={setLocale}
                items={type.locales.map((l) => ({ value: l, label: language(l) }))}
              />
            )
            : null}
          <fieldset className="plain" disabled={!allows.edit}>
            {type.fields.map((f) => {
              const of = f.localized ? locale : type.defaultLocale;
              const value = valueIn(f, now.fields, of);
              return (
                <div key={`${f.name} ${of} ${turn}`} lang={f.localized ? of : undefined}>
                  <FieldInput
                    field={f}
                    value={value}
                    open={type.public}
                    error={errorOf(f.name, of)}
                    hint={f.localized && of !== type.defaultLocale && value === undefined
                      ? t("inheritsFrom", { language: language(type.defaultLocale) })
                      : undefined}
                    onChange={(v) => write(f, of, v)}
                  />
                </div>
              );
            })}
            {addressed
              ? (
                <Field
                  label={t("address")}
                  hint={t(type.slugFrom ? "addressHint" : "addressHintOwn")}
                  error={taken ? t("taken") : errorOf(SLUG, locale)}
                >
                  <Input
                    name="slug"
                    value={now.slug[locale] ?? ""}
                    maxLength={128}
                    autoCapitalize="none"
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(e) => {
                      setTaken(false);
                      writeSlug(locale, e.target.value.trim());
                    }}
                  />
                </Field>
              )
              : null}
          </fieldset>
        </form>

        <div className="record__side">
          <section className="panel">
            <h2>{t("status")}</h2>
            <p className="tight">
              {!entry
                ? t("newSays")
                : !type.public
                ? t("notPublicSays")
                : entry.status === "modified"
                ? t("modifiedSays", { when: moment(entry.publishedAt) })
                : t(entry.status === "draft" ? "draftSays" : "publishedSays")}
            </p>
            {entry?.publishAt ? <p className="tight">{t("goesOut", { when: moment(entry.publishAt) })}</p> : null}
            {entry?.unpublishAt ? <p className="tight">{t("comesDown", { when: moment(entry.unpublishAt) })}</p> : null}
            {entry?.scheduleError ? <Alert tone="danger" title={t("scheduleFailed")}>{t("scheduleFailedHint")}</Alert> : null}
            <p className="quiet" role="status">
              {edit ? t("unsaved") : entry ? t("lastSaved", { when: moment(entry.updatedAt) }) : ""}
            </p>
            <div className="dash-row">
              {allows.publish && (allows.edit || entry)
                ? (
                  <Button
                    variant="primary"
                    loading={publishing.busy}
                    disabled={saving.busy || (entry?.status === "published" && !edit)}
                    onClick={() => void publishing.start()}
                  >
                    {t("publish")}
                  </Button>
                )
                : null}
              {allows.edit
                ? (
                  <Button
                    variant={allows.publish ? "secondary" : "primary"}
                    loading={saving.busy}
                    disabled={publishing.busy || (!!entry && !edit)}
                    onClick={() => void saving.start()}
                  >
                    {t("save")}
                  </Button>
                )
                : null}
              {edit ? <Button variant="ghost" disabled={busy} onClick={() => setOpen({ kind: "discard" })}>{t("discard")}</Button> : null}
            </div>
          </section>
          {entry && (allows.edit || allows.publish)
            ? (
              <section className="panel">
                <h2>{t("more")}</h2>
                <div className="dash-row">
                  {allows.publish
                    ? <Button icon="calendar" disabled={busy || !!edit} onClick={() => setOpen({ kind: "schedule" })}>{t("schedule")}</Button>
                    : null}
                  {allows.edit ? <Button icon="link" onClick={() => setOpen({ kind: "preview" })}>{t("preview")}</Button> : null}
                  {allows.publish && entry.status !== "draft"
                    ? <Button icon="eye-slash" disabled={busy} onClick={() => setOpen({ kind: "takeDown" })}>{t("takeDown")}</Button>
                    : null}
                  {allows.edit && (allows.publish || entry.status === "draft")
                    ? <Button icon="trash" disabled={busy} onClick={() => setOpen({ kind: "delete" })}>{t("delete")}</Button>
                    : null}
                </div>
              </section>
            )
            : null}
          {entry ? <Versions onRestore={(version) => setOpen({ kind: "restore", version })} /> : null}
        </div>
      </div>

      {open?.kind === "schedule"
        ? <ScheduleAsk entry={entry!} change={(s, b) => change(entry!, s, b)} onClose={() => setOpen(null)} />
        : null}
      {open?.kind === "preview" ? <PreviewAsk id={entry!.objectId} onClose={() => setOpen(null)} /> : null}
      {open?.kind === "takeDown"
        ? (
          <Ask
            title={t("takeDownTitle", { name })}
            hint={t("takeDownHint")}
            action={t("takeDown")}
            onClose={() => setOpen(null)}
            run={() => step(() => change(entry!, "/unpublish"), t("takenDown"))}
          />
        )
        : null}
      {open?.kind === "restore"
        ? (
          <Ask
            title={t("restoreTitle", { when: moment(open.version.publishedAt) })}
            hint={t("restoreHint")}
            action={t("restore")}
            onClose={() => setOpen(null)}
            run={() =>
              step(async () => {
                await change(entry!, `/versions/${open.version.version}/restore`);
                reset();
              }, t("restored"))}
          />
        )
        : null}
      <ConfirmDialog
        open={open?.kind === "delete"}
        onOpenChange={(on) => on || setOpen(null)}
        title={t("deleteTitle", { name })}
        description={t("deleteHint")}
        confirmLabel={t("delete")}
        cancelLabel={t("goBack")}
        intent="danger"
        onConfirm={() => void removing.start()}
      />
      <ConfirmDialog
        open={open?.kind === "discard"}
        onOpenChange={(on) => on || setOpen(null)}
        title={t("discardTitle")}
        description={t("discardHint")}
        confirmLabel={t("discard")}
        cancelLabel={t("keepWriting")}
        intent="danger"
        onConfirm={reset}
      />
      {open?.kind === "conflict"
        ? (
          <Ask
            title={t("conflictTitle")}
            hint={t("conflictHint")}
            action={t("loadLast")}
            danger
            onClose={() => setOpen(null)}
            run={async () => {
              setEntry(await zenith.call<Entry>(entryPath(entry!.objectId)));
              reloadVersions();
              reset();
            }}
          />
        )
        : null}
    </Screen>
  );
}

function Existing({ types }: { types: ContentType[] }) {
  const c = texts.useText();
  const links = useLinks();
  const loaded = useAtomValue(loadedEntryAtom);
  const reload = useSetAtom(loadedEntryAtom);
  const entry = useAtomValue(entryAtom);
  const type = types.find((x) => x.name === entry?.type);
  return entry && type
    ? <Editor key={entry.objectId} type={type} entry={entry} />
    : (
      <Screen wide title={c("content")} above={<a className="z-link" {...links.to("content")}>{c("content")}</a>}>
        <Loaded of={loaded} reload={reload} rows={8}>{() => null}</Loaded>
      </Screen>
    );
}

export default function EntryPage() {
  const c = texts.useText();
  const place = useAtomValue(placeAtom);
  const types = useAtomValue(typesAtom);
  const reload = useSetAtom(typesAtom);
  const unsaved = useAtomValue(anyEditAtom);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [unsaved]);
  if (!types.data || !place) {
    return <Screen wide title={c("content")}><Loaded of={types} reload={reload} rows={8}>{() => null}</Loaded></Screen>;
  }
  if ("id" in place) return <Existing types={types.data} />;
  const type = types.data.find((x) => x.name === place.newOf);
  return type
    ? <Editor key={type.name} type={type} entry={null} />
    : <Screen wide title={c("pageNotFound")}><></></Screen>;
}
