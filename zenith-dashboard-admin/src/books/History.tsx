/** What has happened with someone or something: calls, meetings, tasks and notes, the latest first. */
import { atom, useAtomValue, useSetAtom } from "jotai";
import { type FormEvent, useState } from "react";
import { Button, Field, Input, NativeSelect, Timeline, TimelineItem, useToast } from "@zuccadev-labs/zuix/zui";
import type { IconName } from "@zuccadev-labs/zuix/zicon/core";
import { resourceAtom } from "@core/state/resource";
import { dateOf, type When } from "../format";
import { ownerOf, permissionsAtom, zenithAtom } from "../state";
import { Loaded } from "../ui/Loaded";
import { useQuickTask, useTask } from "../ui/use-task";
import { type BookId, BOOKS, fieldOf, routeOf } from "./definitions";
import { mayManage, nameOf, type Page, placeAtom, type Row } from "./state";
import { RecordLink, useMoment, useRecordName } from "./show";
import { bookTexts, valueLabel } from "./texts";

/** The field of an activity that points at a record of each list. */
export const ABOUT: Partial<Record<BookId, string>> = { contacts: "contact", accounts: "account", deals: "deal", leads: "lead" };
const ICONS: Record<string, IconName> = {
  call: "phone",
  email: "envelope",
  meeting: "users",
  task: "check-circle",
  note: "pencil-square",
  system: "bolt",
};
const book = BOOKS.activities;
const STEP = 20;
const shownAtom = atom<{ of: string; n: number }>({ of: "", n: STEP });

const historyAtom = resourceAtom<Page>((get, signal) => {
  const place = get(placeAtom);
  const about = place?.id && ABOUT[place.book.id];
  if (!about) return undefined;
  const shown = get(shownAtom);
  return get(zenithAtom)?.call<Page>(routeOf(book), {
    query: {
      where: JSON.stringify({ [`${about}.objectId`]: place.id }),
      order: "-date",
      limit: shown.of === place.id ? shown.n : STEP,
      count: 1,
    },
    signal,
  });
}, (get) => `${ownerOf(get)}\0${get(placeAtom)?.id}`);

export function History({ of, id }: { of: BookId; id: string }) {
  const t = bookTexts.useText();
  const moment = useMoment();
  const nameOfRecord = useRecordName();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const manages = mayManage(useAtomValue(permissionsAtom), book);
  const history = useAtomValue(historyAtom);
  const reload = useSetAtom(historyAtom);
  const more = useSetAtom(shownAtom);
  const [type, setType] = useState("note");
  const [subject, setSubject] = useState("");
  const [missing, setMissing] = useState(false);
  const add = useTask(async () => {
    await zenith.call(routeOf(book), {
      method: "POST",
      body: { type, subject: subject.trim(), [`${ABOUT[of]}Id`]: id },
    });
    setSubject("");
    reload();
  });
  const finish = useQuickTask(async (row: Row) => {
    await zenith.call(routeOf(book, row.objectId), { method: "PUT", body: { completedAt: new Date().toISOString() } });
    toast({ title: t("markedDone"), intent: "success" });
    reload();
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setMissing(!subject.trim());
    if (subject.trim()) void add.start();
  };
  return (
    <section className="panel" aria-labelledby="history">
      <h2 id="history">{t("history")}</h2>
      {manages
        ? (
          <form className="note" onSubmit={submit} noValidate>
            <Field label={t("f_type")}>
              <NativeSelect
                value={type}
                onChange={(e) => setType(e.target.value)}
                options={fieldOf(book, "type").choices!.map((v) => ({ value: v, label: valueLabel(t, v) }))}
              />
            </Field>
            <Field label={t("whatHappened")} error={missing ? t("requiredField") : add.error} className="note__what">
              <Input
                name="subject"
                maxLength={200}
                value={subject}
                autoComplete="off"
                onChange={(e) => {
                  setSubject(e.target.value);
                  setMissing(false);
                }}
              />
            </Field>
            <Button type="submit" loading={add.busy}>{t("addActivity")}</Button>
          </form>
        )
        : null}
      <Loaded of={history} reload={reload} rows={4}>
        {(page) =>
          page.results.length
            ? (
              <>
                <Timeline>
                  {page.results.map((a) => {
                    const due = dateOf(a.dueAt as When);
                    const pending = !!due && !a.completedAt;
                    return (
                      <TimelineItem
                        key={a.objectId}
                        icon={ICONS[String(a.type)] ?? "clock"}
                        title={<RecordLink book={book} id={a.objectId}>{nameOfRecord(book, a, page.names)}</RecordLink>}
                        time={dateOf(a.date as When)?.toISOString()}
                        timeLabel={[valueLabel(t, a.type), moment(a.date), nameOf(a.owner, page.names)].filter(Boolean).join(", ")}
                        tone={pending && due < new Date() ? "danger" : undefined}
                        description={String(a.notes ?? "") || undefined}
                      >
                        {pending || a.completedAt
                          ? (
                            <span className="dash-row quiet">
                              {a.completedAt ? t("doneOn", { date: moment(a.completedAt) }) : t("dueBy", { date: moment(a.dueAt) })}
                              {pending && manages
                                ? <Button size="sm" variant="ghost" icon="check" onClick={() => void finish.start(a)}>{t("markDone")}</Button>
                                : null}
                            </span>
                          )
                          : null}
                      </TimelineItem>
                    );
                  })}
                </Timeline>
                {page.count > page.results.length
                  ? <Button variant="ghost" onClick={() => more({ of: id, n: page.results.length + STEP })}>{t("seeOlder")}</Button>
                  : null}
              </>
            )
            : <p className="quiet">{t("noHistory")}</p>}
      </Loaded>
    </section>
  );
}
