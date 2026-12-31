import { useAtomValue, useSetAtom } from "jotai";
import { Badge, Button, type MenuEntry, Switch } from "@zuccadev-labs/zuix/zui";
import { canWriteAtom, type Flag, flagsAtom } from "../../state";
import { tools } from "../../i18n/tools";
import { zen } from "../../i18n/zenith";
import { Page, Refresh } from "../../ui/Page";
import { Listing, useCall, useOpen, useOperate } from "./parts";

export default function Flags() {
  const z = zen.useText();
  const t = tools.useText();
  const reload = useSetAtom(flagsAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const open = useOpen();
  const call = useCall();
  const operate = useOperate();
  const at = (f: Flag) => `/zen/flags/${encodeURIComponent(f.name)}`;
  const menu = (f: Flag): MenuEntry[] => [
    { type: "item", id: "try", label: z("tryFlag"), icon: "user", onSelect: () => open({ kind: "tryFlag", flag: f }) },
    ...(canWrite
      ? [
        { type: "item", id: "edit", label: t("edit"), icon: "pencil", onSelect: () => open({ kind: "flag", flag: f }) },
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
              title: z("deleteFlag", { name: f.name }),
              description: z("deleteFlagHint"),
              action: t("remove"),
              danger: true,
              run: () => call(at(f), "DELETE", undefined, [flagsAtom]),
            }),
        },
      ] satisfies MenuEntry[]
      : []),
  ];
  /** Who gets it, once it is on. */
  const reach = ({ rolloutPercentage: percent, targeting: { users = [], roles = [], segments = [], beta } }: Flag) => {
    const named = [
      ...(users.length ? [z("flagUsers", { count: users.length })] : []),
      ...roles,
      ...segments,
      ...(beta ? [z("flagBeta")] : []),
    ];
    return [percent === 100 ? z("everyone") : `${percent} %`, ...(percent === 100 ? [] : named)].join(", ");
  };
  return (
    <Page
      title={z("section_flags")}
      actions={
        <>
          <Refresh onClick={reload} />
          {canWrite ? <Button variant="primary" icon="plus" onClick={() => open({ kind: "flag" })}>{z("newFlag")}</Button> : null}
        </>
      }
    >
      <Listing
        atom={flagsAtom}
        caption={z("section_flags")}
        rowKey={(f) => f.name}
        empty={{ icon: "power", title: z("noFlags"), description: z("noFlagsHint") }}
        menu={menu}
        columns={[
          {
            key: "name",
            header: t("name"),
            render: (f) => (
              <span className="stack">
                <code translate="no">{f.name}</code>
                {f.description ? <span className="muted wrap">{f.description}</span> : null}
              </span>
            ),
          },
          { key: "reach", header: z("flagReach"), render: (f) => <span className="wrap">{reach(f)}</span> },
          { key: "seen", header: z("flagClient"), render: (f) => (f.clientVisible ? <Badge>{z("flagInApp")}</Badge> : z("flagServer")) },
          {
            key: "on",
            header: z("flagOn"),
            align: "end",
            render: (f) => (
              <Switch
                size="sm"
                checked={f.enabled}
                disabled={!canWrite}
                aria-label={f.name}
                onCheckedChange={(enabled) => void operate(at(f), "PUT", { body: { enabled }, reload: [flagsAtom] })}
              />
            ),
          },
        ]}
      />
    </Page>
  );
}
