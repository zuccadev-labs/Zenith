import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { type FormEvent, type ReactNode, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Alert, Badge, Button, CodeBlock, DescriptionList, EmptyState, Field, Input, StatGroup } from "@zuccadev-labs/zuix/zui";
import { isMissing } from "@core/api/zenith";
import { resourceAtom } from "@core/state/resource";
import { useAction } from "@core/ui/use-action";
import {
  AUDIT_ROWS,
  auditAtom,
  auditFilterAtom,
  canWriteAtom,
  cellsAtom,
  type Encryption,
  encryptionAtom,
  type EngineTab,
  engineTabsAtom,
  hasPieceAtom,
  type Migration,
  migrationsAtom,
  operatorAtom,
  queueAtom,
} from "../../state";
import { zen, type ZenKey } from "../../i18n/zenith";
import { useSlug } from "../../ui/navigation";
import { LatestOnly, Loaded, Page, Refresh } from "../../ui/Page";
import { StatusBadge } from "../tools/Cloud";
import { useDates } from "../tools/format";
import { Listing, type Reloadable, Rows, useCall, useOpen, useOperate } from "./parts";

const LISTS: Partial<Record<EngineTab, Reloadable>> = { queue: queueAtom, migrations: migrationsAtom, cells: cellsAtom, encryption: encryptionAtom, audit: auditAtom };

export default function Engine() {
  const z = zen.useText();
  const slug = useSlug();
  const store = useStore();
  const navigate = useNavigate();
  const tabs = useAtomValue(engineTabsAtom);
  const { tab = tabs[0] } = useParams() as { tab?: EngineTab };
  const Panel = { queue: Queue, migrations: Migrations, cells: CellsPanel, limits: Limits, encryption: EncryptionPanel, audit: Audit }[tab ?? "queue"] ?? Queue;
  const list = tab && LISTS[tab];
  return (
    <Page
      title={z("section_engine")}
      tabs={tabs.map((value) => ({ value, label: z(`tab_${value}` as ZenKey) }))}
      tab={tab}
      onTab={(next) => navigate(`/apps/${encodeURIComponent(slug)}/engine/${next}`)}
      actions={list ? <Refresh onClick={() => store.set(list)} /> : undefined}
    >
      <Panel />
    </Page>
  );
}

function Queue() {
  const z = zen.useText();
  const { date } = useDates();
  const operate = useOperate();
  const canWrite = useAtomValue(canWriteAtom);
  const jobs = useAtomValue(queueAtom);
  return (
    <>
    <LatestOnly rows={jobs.data} max={100} />
    <Listing
      atom={queueAtom}
      caption={z("tab_queue")}
      rowKey={(j) => j.jobId}
      nameOf={(j) => j.type}
      empty={{ icon: "list-bullet", title: z("noQueue"), description: z("noQueueHint") }}
      menu={canWrite
        ? (j) =>
          j.status === "failed"
            ? [{ type: "item", id: "retry", label: z("retry"), icon: "arrow-path", onSelect: () => void operate(`/queue/jobs/${encodeURIComponent(j.jobId)}/retry`, "POST", { done: z("retried"), reload: [queueAtom] }) }]
            : []
        : undefined}
      columns={[
        {
          key: "type",
          header: z("jobType"),
          render: (j) => (
            <span className="stack">
              <code translate="no">{j.type}</code>
              {j.lastError ? <span className="bad">{j.lastError}</span> : null}
            </span>
          ),
        },
        { key: "status", header: z("status"), render: (j) => <StatusBadge status={j.status} /> },
        { key: "attempts", header: z("attempts"), align: "end", render: (j) => `${j.attempts}/${j.maxAttempts}` },
        { key: "next", header: z("nextTry"), render: (j) => (j.status === "pending" ? date(j.nextAttemptAt) : "–") },
        { key: "created", header: z("created"), render: (j) => date(j.createdAt) },
      ]}
    />
    </>
  );
}

function Migrations() {
  const z = zen.useText();
  const { date } = useDates();
  const [migrations, reload] = useAtom(migrationsAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const open = useOpen();
  const call = useCall();
  const actions = (list: Migration[]) => {
    const pending = list.filter((m) => m.status === "pending").length;
    const last = list.filter((m) => m.status === "applied" && !m.engine).sort((a, b) => (a.appliedAt ?? "").localeCompare(b.appliedAt ?? "") || a.name.localeCompare(b.name)).at(-1);
    return (
      <div className="page__bar">
        {pending
          ? (
            <Button
              variant="primary"
              icon="play"
              onClick={() =>
                open({
                  kind: "confirm",
                  title: z("runMigrations"),
                  description: z("runMigrationsHint", { count: pending }),
                  action: z("runMigrations"),
                  run: () => call("/zen/migrations/run", "POST", {}, [migrationsAtom]),
                })}
            >
              {z("runMigrations")}
            </Button>
          )
          : null}
        {last
          ? (
            <Button
              onClick={() =>
                open({
                  kind: "confirm",
                  title: z("rollback"),
                  description: z("rollbackHint", { name: last.name }),
                  action: z("rollback"),
                  danger: true,
                  run: () => call("/zen/migrations/rollback", "POST", { steps: 1 }, [migrationsAtom]),
                })}
            >
              {z("rollback")}
            </Button>
          )
          : null}
      </div>
    );
  };
  return (
    <Loaded of={migrations} reload={reload}>
      {(list) => (
        <>
          {canWrite && list.length ? actions(list) : null}
          <Rows
            rows={list}
            caption={z("tab_migrations")}
            rowKey={(m) => m.name}
            empty={{ icon: "circle-stack", title: z("noMigrations") }}
            columns={[
              { key: "name", header: z("tab_migrations"), render: (m) => <code className="wrap" translate="no">{m.name}</code> },
              {
                key: "status",
                header: z("status"),
                render: (m) => <Badge tone={m.status === "applied" ? "success" : "warning"}>{m.status === "applied" || m.status === "pending" ? z(`migration_${m.status}`) : m.status}</Badge>,
              },
              { key: "applied", header: z("applied"), render: (m) => date(m.appliedAt) },
            ]}
          />
        </>
      )}
    </Loaded>
  );
}

interface Cell {
  name: string;
  status?: string;
}
/** The cells of each class. They are asked for one class at a time. */
const cellListAtom = resourceAtom(async (get, signal) => {
  const zenith = get(operatorAtom);
  const classes = get(cellsAtom).data?.classes ?? [];
  if (!zenith) return [];
  const lists = await Promise.all(
    classes.map(({ binding }) => zenith.call<{ cells?: (Cell | string)[] }>(`/zen/cells/${encodeURIComponent(binding)}`, { signal })),
  );
  return classes.map((c, i) => ({ ...c, cells: (lists[i]!.cells ?? []).map((x): Cell => (typeof x === "string" ? { name: x } : x)) }));
}, (get) => (get(cellsAtom).data?.classes ?? []).map((c) => c.binding).join());

function CellsPanel() {
  const z = zen.useText();
  const [cells, reload] = useAtom(cellsAtom);
  const [lists, reloadLists] = useAtom(cellListAtom);
  const operate = useOperate();
  const canWrite = useAtomValue(canWriteAtom);
  return (
    <Loaded of={cells} reload={reload}>
      {(c) => (
        <>
          <StatGroup
            align="start"
            items={[
              { label: z("provider"), value: c.provider },
              { label: z("resident"), value: c.resident },
              { label: z("activations"), value: c.activations },
              { label: z("hibernations"), value: c.hibernations },
              { label: z("alarms"), value: c.alarms },
            ]}
          />
          <Loaded of={lists} reload={reloadLists}>
            {(classes) =>
              classes.map(({ binding, className, cells: rows }) => (
                <section key={binding}>
                  <h2 className="section__title" translate="no">{className}</h2>
                  <Rows
                    rows={rows}
                    caption={className}
                    rowKey={(x) => x.name}
                    empty={{ icon: "cube", title: z("noCells") }}
                    menu={canWrite
                      ? (x) => [{
                        type: "item",
                        id: "sleep",
                        label: z("hibernate"),
                        icon: "moon",
                        onSelect: () =>
                          void operate(`/zen/cells/${encodeURIComponent(binding)}/${encodeURIComponent(x.name)}/hibernate`, "POST", {
                            done: z("hibernated", { name: x.name }),
                            reload: [cellsAtom, cellListAtom],
                          }),
                      }]
                      : undefined}
                    columns={[{ key: "name", header: z("tab_cells"), render: (x) => <code className="wrap" translate="no">{x.name}</code> }]}
                  />
                </section>
              ))}
          </Loaded>
        </>
      )}
    </Loaded>
  );
}

function Limits() {
  const has = useAtomValue(hasPieceAtom);
  return (
    <div className="work">
      <RateLimit />
      {has("cache") ? <Cache /> : null}
    </div>
  );
}

function RateLimit() {
  const z = zen.useText();
  const canWrite = useAtomValue(canWriteAtom);
  const call = useCall();
  const [name, setName] = useState("");
  const [found, setFound] = useState<{ name: string; count: number }>();
  const look = useAction(async () => {
    const { count } = await call<{ count: number }>(`/ratelimit/${encodeURIComponent(name.trim())}`, "GET");
    setFound({ name: name.trim(), count });
  });
  const reset = useAction(async () => {
    await call(`/ratelimit/${encodeURIComponent(found!.name)}`, "DELETE");
    setFound({ name: found!.name, count: 0 });
  });
  return (
    <Lookup label={z("rateKey")} hint={z("rateKeyHint")} value={name} onChange={setName} busy={look.busy} error={look.error ?? reset.error} onLook={() => void look.start()}>
      {found
        ? (
          <>
            <p role="status">{z("counted", { count: found.count })}</p>
            {canWrite && found.count ? <Button onClick={() => void reset.start()} loading={reset.busy}>{z("reset")}</Button> : null}
          </>
        )
        : null}
    </Lookup>
  );
}

function Cache() {
  const z = zen.useText();
  const canWrite = useAtomValue(canWriteAtom);
  const call = useCall();
  const [name, setName] = useState("");
  const [found, setFound] = useState<{ name: string; value?: unknown }>();
  const look = useAction(async () => {
    try {
      setFound({ name: name.trim(), value: await call<unknown>(`/cache/${encodeURIComponent(name.trim())}`, "GET") });
    } catch (e) {
      if (!isMissing(e)) throw e;
      setFound({ name: name.trim() });
    }
  });
  const forget = useAction(async () => {
    await call(`/cache/${encodeURIComponent(found!.name)}`, "DELETE");
    setFound({ name: found!.name });
  });
  return (
    <Lookup label={z("cacheKey")} value={name} onChange={setName} busy={look.busy} error={look.error ?? forget.error} onLook={() => void look.start()}>
      {found
        ? found.value === undefined
          ? <p role="status">{z("cacheMiss")}</p>
          : (
            <>
              <CodeBlock label={found.name} code={JSON.stringify(found.value, null, 2)} wrap maxHeight="20rem" />
              {canWrite ? <Button onClick={() => void forget.start()} loading={forget.busy}>{z("forget")}</Button> : null}
            </>
          )
        : null}
    </Lookup>
  );
}

function Lookup({ label, hint, value, onChange, busy, error, onLook, children }: {
  label: string;
  hint?: string;
  value: string;
  onChange: (text: string) => void;
  busy: boolean;
  error?: string;
  onLook: () => void;
  children: ReactNode;
}) {
  const z = zen.useText();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim()) onLook();
  };
  return (
    <form className="work__form" onSubmit={submit}>
      <Field label={label} hint={hint}>
        <Input mono spellCheck={false} autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} />
      </Field>
      <div className="page__bar">
        <Button type="submit" icon="magnifying-glass" loading={busy} disabled={!value.trim()}>{z("look")}</Button>
      </div>
      {error ? <Alert tone="danger" role="alert">{error}</Alert> : null}
      {children}
    </form>
  );
}

function EncryptionPanel() {
  const z = zen.useText();
  const [status, reload] = useAtom(encryptionAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const open = useOpen();
  const call = useCall();
  const ask = (title: string, description: string, path: string) =>
    open({ kind: "confirm", title, description, action: title, run: () => call(`/field-encryption/keys/${path}`, "POST", {}, [encryptionAtom]) });
  return (
    <Loaded of={status} reload={reload}>
      {(s: Encryption) => (
        <>
          <DescriptionList
            divided
            items={[
              { term: z("provider"), description: s.provider ?? "–" },
              { term: z("keyring"), description: s.keyring ?? "–" },
              { term: z("dataKeys"), description: String(s.keys.length) },
              { term: z("shredded"), description: s.shredded.length ? s.shredded.map(String).join(", ") : "–" },
            ]}
          />
          {canWrite
            ? (
              <div className="page__bar">
                <Button icon="key" onClick={() => ask(z("rotateDataKey"), z("rotateDataKeyHint"), "rotate")}>{z("rotateDataKey")}</Button>
                <Button icon="arrow-path" onClick={() => ask(z("rewrap"), z("rewrapHint"), "rewrap")}>{z("rewrap")}</Button>
              </div>
            )
            : null}
          <h2 className="section__title">{z("encryptedFields")}</h2>
          {s.classes.length
            ? (
              <ul className="plain">
                {s.classes.flatMap((c) =>
                  c.fields.map((f) => (
                    <li key={`${c.className}.${f.name}`}>
                      <code translate="no">{`${c.className}.${f.name}`}</code>
                      {f.searchable ? <Badge>{z("searchable")}</Badge> : null}
                    </li>
                  ))
                )}
              </ul>
            )
            : <EmptyState icon="lock-closed" headingLevel={3} title={z("noEncrypted")} description={z("noEncryptedHint")} />}
        </>
      )}
    </Loaded>
  );
}

function Audit() {
  const z = zen.useText();
  const { date } = useDates();
  const setFilter = useSetAtom(auditFilterAtom);
  const entries = useAtomValue(auditAtom).data;
  const [actor, setActor] = useState("");
  const [resource, setResource] = useState("");
  return (
    <>
      <form
        className="page__bar"
        onSubmit={(e) => {
          e.preventDefault();
          setFilter({ actor: actor.trim(), resource: resource.trim() });
        }}
      >
        <Field label={z("actor")}><Input value={actor} onChange={(e) => setActor(e.target.value)} /></Field>
        <Field label={z("resource")}><Input value={resource} onChange={(e) => setResource(e.target.value)} /></Field>
        <Button type="submit" icon="funnel">{z("look")}</Button>
      </form>
      <LatestOnly rows={entries} max={AUDIT_ROWS} />
      <Listing
        atom={auditAtom}
        caption={z("tab_audit")}
        rowKey={(e) => e.objectId}
        empty={{ icon: "shield-check", title: z("noAudit"), description: z("noAuditHint") }}
        columns={[
          { key: "when", header: z("when"), render: (e) => date(e.timestamp ?? e.createdAt) },
          { key: "actor", header: z("actor"), render: (e) => <span className="wrap" translate="no">{e.actor}</span> },
          { key: "action", header: z("action"), render: (e) => <code translate="no">{e.action}</code> },
          { key: "resource", header: z("resource"), render: (e) => <span className="wrap" translate="no">{[e.resource, e.resourceId].filter(Boolean).join(" ")}</span> },
        ]}
      />
    </>
  );
}
