import { useAtomValue, useSetAtom } from "jotai";
import { Button, type MenuEntry, Switch } from "@zuccadev-labs/zuix/zui";
import { canWriteAtom, type Rule, rulesAtom } from "../../state";
import { tools } from "../../i18n/tools";
import { zen } from "../../i18n/zenith";
import { Page, Refresh } from "../../ui/Page";
import { useDates } from "../tools/format";
import { Listing, useCall, useOpen, useOperate } from "./parts";

export default function Automation() {
  const z = zen.useText();
  const t = tools.useText();
  const { date } = useDates();
  const reload = useSetAtom(rulesAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const open = useOpen();
  const call = useCall();
  const operate = useOperate();
  const menu = (r: Rule): MenuEntry[] => [
    { type: "item", id: "runs", label: z("seeRuns"), icon: "list-bullet", onSelect: () => open({ kind: "ruleRuns", rule: r }) },
    ...(canWrite
      ? [
        { type: "item", id: "try", label: z("testRule"), icon: "play", onSelect: () => open({ kind: "tryRule", rule: r }) },
        { type: "item", id: "edit", label: t("edit"), icon: "pencil", onSelect: () => open({ kind: "rule", rule: r }) },
        { type: "separator" },
        {
          type: "item",
          id: "delete",
          label: t("remove"),
          icon: "trash",
          danger: true,
          onSelect: () =>
            open({
              kind: "confirm",
              title: z("deleteRule", { name: r.name }),
              description: z("deleteRuleHint"),
              action: t("remove"),
              danger: true,
              run: () => call(`/zen/automation/rules/${r.objectId}`, "DELETE", undefined, [rulesAtom]),
            }),
        },
      ] satisfies MenuEntry[]
      : []),
  ];
  return (
    <Page
      title={z("section_automation")}
      actions={
        <>
          <Refresh onClick={reload} />
          {canWrite ? <Button variant="primary" icon="plus" onClick={() => open({ kind: "rule" })}>{z("newRule")}</Button> : null}
        </>
      }
    >
      <Listing
        atom={rulesAtom}
        caption={z("section_automation")}
        rowKey={(r) => r.objectId}
        nameOf={(r) => r.name}
        empty={{ icon: "arrow-path", title: z("noRules"), description: z("noRulesHint") }}
        menu={menu}
        columns={[
          {
            key: "name",
            header: t("name"),
            render: (r) => (
              <span className="stack">
                <span translate="no">{r.name}</span>
                {r.description ? <span className="muted">{r.description}</span> : null}
              </span>
            ),
          },
          {
            key: "event",
            header: z("event"),
            render: (r) => <code className="wrap" translate="no">{[r.trigger.event, r.trigger.className].filter(Boolean).join(" · ")}</code>,
          },
          { key: "actions", header: z("actionsDo"), render: (r) => <span className="wrap" translate="no">{r.actions.map((a) => a.type).join(", ")}</span> },
          {
            key: "runs",
            header: z("lastRun"),
            render: (r) => (
              <span className="stack">
                {r.lastRunAt ? date(r.lastRunAt) : z("never")}
                <span className="muted">{z("ruleRuns", { count: r.runCount })}</span>
              </span>
            ),
          },
          {
            key: "on",
            header: z("ruleOn"),
            render: (r) => (
              <Switch
                size="sm"
                checked={r.isActive}
                disabled={!canWrite}
                aria-label={r.name}
                onCheckedChange={() => void operate(`/zen/automation/rules/${r.objectId}/toggle`, "POST", { reload: [rulesAtom] })}
              />
            ),
          },
        ]}
      />
    </Page>
  );
}
