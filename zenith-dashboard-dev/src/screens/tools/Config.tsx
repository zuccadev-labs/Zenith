import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { Badge, Button, DataTable, EmptyState, IconButton } from "@zuccadev-labs/zuix/zui";
import { toText, typeOf } from "@core/parse/values";
import { canWriteAtom, configAtom, dialogAtom } from "../../state";
import { tools } from "../../i18n/tools";
import { Loaded, Page, Refresh } from "../../ui/Page";

export default function Config() {
  const t = tools.useText();
  const [config, reload] = useAtom(configAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const open = useSetAtom(dialogAtom);
  const create = <Button variant="primary" icon="plus" onClick={() => open({ kind: "configParam" })}>{t("newParam")}</Button>;
  return (
    <Page title={t("section_config")} actions={<><Refresh onClick={reload} />{canWrite ? create : null}</>}>
      <Loaded of={config} reload={reload}>
        {(params) =>
          params.length
            ? (
              <DataTable
                caption={t("section_config")}
                captionHidden
                rows={params}
                rowKey={(p) => p.name}
                columns={[
                  {
                    key: "name",
                    header: t("name"),
                    render: (p) => (
                      <span className="stack">
                        <code translate="no">{p.name}</code>
                        {p.masterKeyOnly ? <Badge>{t("masterOnly")}</Badge> : null}
                      </span>
                    ),
                  },
                  { key: "type", header: t("type"), render: (p) => <span translate="no">{typeOf(p.value) ?? "null"}</span> },
                  { key: "value", header: t("value"), render: (p) => <span className="wrap clamp" translate="no">{toText(p.value)}</span> },
                  ...(canWrite
                    ? [{
                      key: "actions",
                      header: "",
                      align: "end" as const,
                      render: (p: (typeof params)[number]) => (
                        <span className="nowrap">
                          <IconButton size="sm" icon="pencil" label={`${t("edit")} ${p.name}`} onClick={() => open({ kind: "configParam", param: p })} />
                          <IconButton size="sm" icon="trash" label={`${t("remove")} ${p.name}`} onClick={() => open({ kind: "deleteParam", param: p })} />
                        </span>
                      ),
                    }]
                    : []),
                ]}
              />
            )
            : (
              <EmptyState
                icon="adjustments-horizontal"
                headingLevel={2}
                title={t("noParams")}
                description={t("noParamsHint")}
              />
            )}
      </Loaded>
    </Page>
  );
}
