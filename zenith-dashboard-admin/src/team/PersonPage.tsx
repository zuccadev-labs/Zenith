/** A person: their account, what their roles let them do, and where they have it open. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import {
  Badge,
  Button,
  ConfirmDialog,
  DescriptionList,
  EmptyState,
  Item,
  ItemGroup,
  useToast,
} from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { covers } from "../permissions";
import { permissionsAtom, zenithAtom } from "../state";
import { useLinks } from "../ui/links";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { type OpenSession, SessionRow, useDevice } from "../ui/sessions";
import { useQuickTask } from "../ui/use-task";
import { AccountOf } from "./Accounts";
import {
  type Account,
  mayAtom,
  nameOf,
  NO_FILTERS,
  personAtom,
  personGoneAtom,
  personRolesAtom,
  personSessionsAtom,
  rolesAtom,
  trailViewAtom,
  userPath,
} from "./data";
import { GiveRole, useAbout, useRoleName, useTakeRole, useWhyNot } from "./give";
import { teamTexts } from "./texts";

function Roles({ person }: { person: Account }) {
  const t = teamTexts.useText();
  const c = texts.useText();
  const links = useLinks();
  const nameOfRole = useRoleName();
  const whyNot = useWhyNot();
  const about = useAbout();
  const may = useAtomValue(mayAtom);
  const mine = useAtomValue(personRolesAtom);
  const reload = useSetAtom(personRolesAtom);
  const reloadRoles = useSetAtom(rolesAtom);
  const [giving, setGiving] = useState(false);
  const done = () => {
    setGiving(false);
    reload();
    reloadRoles();
  };
  const taking = useTakeRole(done);
  if (mine.data === null) return null;
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>{c("roles")}</h2>
        {may.giveRoles && mine.data ? <Button size="sm" icon="plus" onClick={() => setGiving(true)}>{t("giveRole")}</Button> : null}
      </div>
      <Loaded of={mine} reload={reload} rows={1}>
        {(data) =>
          data!.results.length
            ? (
              <ItemGroup divided aria-label={c("roles")}>
                {data!.results.map((r) => (
                  <Item
                    key={r.name}
                    size="sm"
                    title={<a className="z-link" {...links.to(`roles/${encodeURIComponent(r.name)}`)}>{nameOfRole(r.name)}</a>}
                    description={may.giveRoles && !r.manageable ? whyNot(r) : about(r) || undefined}
                    actions={may.giveRoles && r.manageable
                      ? (
                        <Button
                          size="sm"
                          aria-label={t("takeRoleOf", { role: nameOfRole(r.name), name: nameOf(person) })}
                          onClick={() => taking.ask({ person, role: r.name })}
                        >
                          {t("takeRole")}
                        </Button>
                      )
                      : undefined}
                  />
                ))}
              </ItemGroup>
            )
            : <p className="quiet">{t("noRolesHere")}</p>}
      </Loaded>
      {giving ? <GiveRole person={person} has={mine.data?.results.map((r) => r.name)} onClose={() => setGiving(false)} onDone={done} /> : null}
      {taking.dialog}
    </section>
  );
}

function Sessions({ person }: { person: Account }) {
  const t = teamTexts.useText();
  const c = texts.useText();
  const device = useDevice();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const may = useAtomValue(mayAtom);
  const open = useAtomValue(personSessionsAtom);
  const reload = useSetAtom(personSessionsAtom);
  const [asking, setAsking] = useState(false);
  const [closing, setClosing] = useState<OpenSession | "all">("all");
  const held = useAtomValue(permissionsAtom);
  const theirs = useAtomValue(personRolesAtom).data?.permissions;
  // Zenith does not let anyone close the sessions of whoever may do more. Unknown, it is Zenith that says.
  const above = !!theirs?.some((p) => !covers(held, p));
  const mayClose = may.sessions && !above;
  const name = nameOf(person);
  const all = closing === "all";
  const ask = (what: typeof closing) => {
    setClosing(what);
    setAsking(true);
  };
  const close = useQuickTask(async () => {
    if (all) await zenith.call(userPath(person.objectId, "/sessions/revoke"), { method: "POST" });
    else await zenith.call(userPath(person.objectId, `/sessions/${encodeURIComponent(closing.sid)}`), { method: "DELETE" });
    toast({ title: all ? t("allClosed", { name }) : c("sessionClosed"), intent: "success" });
    reload();
  });
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>{c("sessions")}</h2>
        {mayClose && open.data?.results.length ? <Button size="sm" onClick={() => ask("all")}>{t("closeAll")}</Button> : null}
      </div>
      <p className="quiet">{t(open.data === null ? "noSessionsHere" : "sessionsHint")}{may.sessions && above ? ` ${t("notToClose")}` : ""}</p>
      {open.data === null
        ? null
        : (
          <Loaded of={open} reload={reload} rows={2}>
            {(data) =>
              data!.results.length
                ? data!.results.map((s) => (
                  <SessionRow
                    key={s.sid}
                    session={s}
                    control={mayClose
                      ? <Button size="sm" aria-label={t("closeOne", { device: device(s) })} onClick={() => ask(s)}>{c("close")}</Button>
                      : null}
                  />
                ))
                : <p className="quiet">{t("noSessions")}</p>}
          </Loaded>
        )}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        intent="danger"
        title={all ? t("closeAllTitle", { name }) : c("closeSession")}
        description={all ? t("closeAllHint") : c("closeSessionHint")}
        confirmLabel={all ? t("closeAll") : c("close")}
        cancelLabel={c("cancel")}
        onConfirm={() => void close.start()}
      />
    </section>
  );
}

function One({ person }: { person: Account }) {
  const t = teamTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const links = useLinks();
  const may = useAtomValue(mayAtom);
  const filter = useSetAtom(trailViewAtom);
  const name = nameOf(person);
  return (
    <Screen
      wide
      title={name}
      above={<a className="z-link" {...links.to("people")}>{c("users")}</a>}
      actions={may.audit
        ? (
          <Button
            icon="clipboard"
            onClick={() => {
              filter({ ...NO_FILTERS, actor: person.objectId, actorName: name });
              links.go("activity-log");
            }}
          >
            {t("seeTrail")}
          </Button>
        )
        : null}
    >
      <div className="record">
        <div className="record__main">
          <Sessions person={person} />
        </div>
        <div className="record__side">
          <section className="panel">
            <h2>{t("details")}</h2>
            <DescriptionList
              divided
              items={[
                {
                  term: t("email"),
                  description: person.email
                    ? (
                      <span className="dash-row">
                        {person.email}
                        <Badge tone={person.emailVerified ? "success" : "neutral"}>{t(person.emailVerified ? "verified" : "notVerified")}</Badge>
                      </span>
                    )
                    : t("noEmail"),
                },
                ...(person.createdAt ? [{ term: t("accountSince"), description: f.day(person.createdAt) }] : []),
              ]}
            />
          </section>
          <AccountOf person={person} />
          <Roles person={person} />
        </div>
      </div>
    </Screen>
  );
}

export default function PersonPage() {
  const t = teamTexts.useText();
  const c = texts.useText();
  const links = useLinks();
  const person = useAtomValue(personAtom);
  const reload = useSetAtom(personAtom);
  if (useAtomValue(personGoneAtom)) {
    return (
      <Screen title={c("users")}>
        <EmptyState
          icon="users"
          headingLevel={2}
          title={t("gonePerson")}
          description={t("gonePersonHint")}
          action={<Button onClick={() => links.go("people")}>{t("backToPeople")}</Button>}
        />
      </Screen>
    );
  }
  if (!person.data) return <Screen title={c("users")}><Loaded of={person} reload={reload} rows={6}>{() => null}</Loaded></Screen>;
  return <One key={person.data.objectId} person={person.data} />;
}
