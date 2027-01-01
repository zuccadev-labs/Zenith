import { useAtom, useAtomValue, useStore } from "jotai";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Alert, Button, CodeBlock, Field, Input } from "@zuccadev-labs/zuix/zui";
import { useAction } from "@core/ui/use-action";
import { backupAtom, customObjectsAtom, type DataTab, dataTabsAtom, operatorAtom, segmentsAtom } from "../../state";
import { tools } from "../../i18n/tools";
import { zen, type ZenKey } from "../../i18n/zenith";
import { useSlug } from "../../ui/navigation";
import { Loaded, Page, Refresh } from "../../ui/Page";
import { download } from "../browser/export";
import { Objects, Segments } from "./DataLists";
import { type Reloadable, Rows, useOpen } from "./parts";

const LISTS: Partial<Record<DataTab, Reloadable>> = { backup: backupAtom, objects: customObjectsAtom, segments: segmentsAtom };

/** The app's data as a whole: a copy of it, the classes made while it runs, groups of people, or one person. */
export default function Data() {
  const z = zen.useText();
  const slug = useSlug();
  const store = useStore();
  const navigate = useNavigate();
  const tabs = useAtomValue(dataTabsAtom);
  const { tab = tabs[0] ?? "backup" } = useParams() as { tab?: DataTab };
  const list = LISTS[tab];
  return (
    <Page
      title={z("section_data")}
      tabs={tabs.map((value) => ({ value, label: z(`tab_${value}` as ZenKey) }))}
      tab={tab}
      onTab={(next) => navigate(`/apps/${encodeURIComponent(slug)}/data/${next}`)}
      actions={list ? <Refresh onClick={() => store.set(list)} /> : null}
    >
      {tab === "person" ? <Person /> : tab === "segments" ? <Segments /> : tab === "objects" ? <Objects /> : <Backup />}
    </Page>
  );
}

const empty = (classes: { rows: number }[]) => classes.filter((c) => !c.rows).length;

function Backup() {
  const z = zen.useText();
  const t = tools.useText();
  const [inventory, reload] = useAtom(backupAtom);
  return (
    <>
      <p className="muted page__intro">{z("backupHint")}</p>
      <CodeBlock label={z("backupCommand")} code="zen backup ./copy" />
      <Loaded of={inventory} reload={reload}>
        {({ classes, excluded, sensitive }) => (
          <>
            {sensitive.length ? <Alert tone="warning" title={z("sensitiveTitle")}>{z("sensitiveHint", { fields: sensitive.join(", ") })}</Alert> : null}
            <h2 className="section__title">{z("backupIn")}</h2>
            <Rows
              rows={classes.filter((c) => c.rows)}
              caption={z("backupIn")}
              rowKey={(c) => c.className}
              empty={{ icon: "archive-box", title: z("backupEmpty") }}
              columns={[
                { key: "class", header: t("className"), render: (c) => <code className="wrap" translate="no">{c.className}</code> },
                { key: "rows", header: z("rows"), align: "end", render: (c) => c.rows },
              ]}
            />
            {empty(classes) ? <p className="muted page__intro">{z("backupNoRows", { count: empty(classes) })}</p> : null}
            {excluded.length
              ? (
                <>
                  <h2 className="section__title">{z("backupOut")}</h2>
                  <Rows
                    rows={excluded}
                    caption={z("backupOut")}
                    rowKey={(c) => c.className}
                    empty={{ icon: "archive-box", title: z("backupEmpty") }}
                    columns={[
                      { key: "class", header: t("className"), render: (c) => <code className="wrap" translate="no">{c.className}</code> },
                      { key: "why", header: z("why"), render: (c) => <span className="wrap">{c.reason}</span> },
                      { key: "rows", header: z("rows"), align: "end", render: (c) => c.rows },
                    ]}
                  />
                </>
              )
              : null}
          </>
        )}
      </Loaded>
    </>
  );
}

function Person() {
  const z = zen.useText();
  const store = useStore();
  const open = useOpen();
  const [typed, setTyped] = useState("");
  const userId = typed.trim();
  const save = useAction(async () => {
    const data = await store.get(operatorAtom)!.call(`/gdpr/export/${encodeURIComponent(userId)}`);
    download(`${userId}.json`, [JSON.stringify(data, null, 2)], "application/json");
  });
  return (
    <>
      <p className="muted page__intro">{z("personHint")}</p>
      {save.error ? <Alert tone="danger" role="alert">{save.error}</Alert> : null}
      <form
        className="page__bar"
        onSubmit={(e) => {
          e.preventDefault();
          if (userId) void save.start();
        }}
      >
        <Field className="page__id" label={z("personId")}>
          <Input mono autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} />
        </Field>
        <Button type="submit" icon="arrow-down-tray" loading={save.busy} disabled={!userId}>{z("personExport")}</Button>
        <Button variant="danger" icon="trash" disabled={!userId} onClick={() => open({ kind: "erasePerson", userId })}>{z("personErase")}</Button>
      </form>
    </>
  );
}
