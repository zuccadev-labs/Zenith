/** Who reads what is for paying readers without paying: the ones the team lets in. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useState } from "react";
import { Badge, Button, ConfirmDialog, DateInput, Field, Input, useToast } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { type Person, UserPicker } from "../customers/show";
import { dateOf, useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { ListTable } from "../ui/ListTable";
import { Screen } from "../ui/Screen";
import { useQuickTask } from "../ui/use-task";
import { COMMUNITY, communityPath, type Grant, grantsAtom, grantsViewAtom, mayAtom, nameIn } from "./data";
import { Nothing, Someone } from "./show";
import { engageTexts } from "./texts";

function Give({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const t = engageTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const [person, setPerson] = useState<Person | null>(null);
  const [until, setUntil] = useState("");
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  // Until the last instant of that day, in the time of whoever gives it.
  const end = until ? new Date(`${until}T23:59:59.999`) : null;
  const badEnd = !!end && !(end.getTime() > Date.now());
  return (
    <Ask
      title={t("giveAccess")}
      hint={t("giveAccessHint")}
      action={t("giveAccess")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!person || badEnd) return;
        await zenith.call(communityPath("premium", person.objectId), { method: "PUT", body: { expiresAt: end?.toISOString() ?? null, note: note.trim() } });
        toast({ title: t("accessGiven", { name: person.username || person.email || "" }), intent: "success" });
        onDone();
      }}
    >
      <Field label={t("person")} required error={tried && !person ? t("required") : undefined}>
        <UserPicker from={`${COMMUNITY}/people`} value={person} onChange={setPerson} />
      </Field>
      <Field label={t("until")} hint={t("untilHint")} error={tried && badEnd ? t("badUntil") : undefined}>
        <DateInput type="date" name="until" value={until} onChange={(e) => setUntil(e.target.value)} />
      </Field>
      <Field label={t("note")}>
        <Input name="note" maxLength={500} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </Ask>
  );
}

export default function PremiumPage() {
  const t = engageTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayAtom);
  const [view, setView] = useAtom(grantsViewAtom);
  const list = useAtomValue(grantsAtom);
  const reload = useSetAtom(grantsAtom);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  const [giving, setGiving] = useState(false);
  const [leaving, setLeaving] = useState<Grant | null>(null);
  const [asking, setAsking] = useState(false);
  const nameOf = (g: Grant | null) => nameIn(list.data?.names, g?.user ?? null) || t("missingAccount");
  const take = useQuickTask(async (g: Grant) => {
    const name = nameOf(g);
    await zenith.call(communityPath("premium", g.userId), { method: "DELETE" });
    toast({ title: t("accessTaken", { name }), intent: "success" });
    reload();
  });
  return (
    <Screen
      wide
      title={c("premium")}
      actions={may.moderate ? <Button variant="primary" icon="plus" onClick={() => setGiving(true)}>{t("giveAccess")}</Button> : undefined}
    >
      <div className="stack">
        <p className="quiet">{t("premiumHint")}</p>
        <ListTable
          list={list}
          reload={reload}
          page={view.page}
          onPage={goTo}
          caption={c("premium")}
          rowKey={(g) => g.userId}
          empty={<Nothing filtered={false} icon="ticket" title={t("noGrants")} hint={t("noGrantsHint")} />}
          columns={[
            { key: "who", header: t("person"), pinned: "start", render: (g) => <span className="book__name"><Someone of={g.user} names={list.data?.names} /></span> },
            {
              key: "until",
              header: t("until"),
              render: (g) => {
                const end = dateOf(g.expiresAt);
                if (!end) return t("noEnd");
                return (
                  <span className="dash-row">
                    <span className="figure">{f.day(g.expiresAt)}</span>
                    {end < new Date() ? <Badge tone="neutral">{t("ended")}</Badge> : null}
                  </span>
                );
              },
            },
            { key: "note", header: t("note"), render: (g) => <span className="book__about">{g.note}</span> },
            ...(may.moderate
              ? [{
                key: "do",
                header: <span className="z-sr-only">{t("actions")}</span>,
                align: "end" as const,
                render: (g: Grant) => (
                  <Button
                    size="sm"
                    aria-label={`${t("takeAccess")}: ${nameOf(g)}`}
                    onClick={() => {
                      setLeaving(g);
                      setAsking(true);
                    }}
                  >
                    {t("takeAccess")}
                  </Button>
                ),
              }]
              : []),
          ]}
        />
      </div>
      {giving ? <Give onClose={() => setGiving(false)} onDone={() => (setGiving(false), reload())} /> : null}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        intent="danger"
        title={t("takeAccessTitle", { name: nameOf(leaving) })}
        description={t("takeAccessHint")}
        confirmLabel={t("takeAccess")}
        cancelLabel={c("cancel")}
        onConfirm={() => leaving && void take.start(leaving)}
      />
    </Screen>
  );
}
