import { useAtomValue, useSetAtom } from "jotai";
import { Badge, Button } from "@zuccadev-labs/zuix/zui";
import { type ApiKey, apiKeysAtom, creatorOf, canWriteAtom } from "../../state";
import { tools } from "../../i18n/tools";
import { zen, type ZenKey } from "../../i18n/zenith";
import { Page, Refresh } from "../../ui/Page";
import { useDates } from "../tools/format";
import { Listing, useCall, useOpen } from "./parts";

const past = (iso?: string | null) => !!iso && Date.parse(iso) < Date.now();
export const keyState = (k: ApiKey) =>
  k.revokedAt ? "revoked" : past(k.expiresAt) ? "expired" : k.rotationExpiresAt ? "rotated" : "active";

export default function Keys() {
  const z = zen.useText();
  const t = tools.useText();
  const { date } = useDates();
  const reload = useSetAtom(apiKeysAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const open = useOpen();
  const call = useCall();
  return (
    <Page
      title={z("section_keys")}
      actions={
        <>
          <Refresh onClick={reload} />
          {canWrite ? <Button variant="primary" icon="plus" onClick={() => open({ kind: "apiKey" })}>{z("newKey")}</Button> : null}
        </>
      }
    >
      <Listing
        atom={apiKeysAtom}
        caption={z("section_keys")}
        rowKey={(k) => k.id}
        nameOf={(k) => k.name}
        empty={{ icon: "key", title: z("noKeys"), description: z("noKeysHint") }}
        columns={[
          {
            key: "name",
            header: t("name"),
            render: (k) => (
              <span className="stack">
                <span translate="no">{k.name}</span>
                <code className="muted" translate="no">{`${k.prefix}_${k.env}_${k.id}…`}</code>
              </span>
            ),
          },
          { key: "scopes", header: z("scopes"), render: (k) => <span className="wrap" translate="no">{k.scopes.join(", ")}</span> },
          {
            key: "state",
            header: z("status"),
            render: (k) => {
              const state = keyState(k);
              return <Badge tone={state === "active" ? "success" : "neutral"}>{z(`key_${state}` as ZenKey)}</Badge>;
            },
          },
          {
            key: "created",
            header: z("created"),
            render: (k) => (
              <span className="stack">
                <span>{date(k.createdAt)}</span>
                <span className="muted" translate="no">{creatorOf(k)}</span>
              </span>
            ),
          },
          { key: "expires", header: z("expires"), render: (k) => (k.expiresAt ? date(k.expiresAt) : z("never")) },
          { key: "used", header: z("lastUsed"), render: (k) => (k.lastUsedAt ? date(k.lastUsedAt) : z("never")) },
        ]}
        menu={canWrite
          ? (k) => {
            if (keyState(k) === "revoked" || keyState(k) === "expired") return [];
            return [
              ...(keyState(k) === "active"
                ? [{ type: "item" as const, id: "rotate", label: z("rotate"), icon: "arrow-path" as const, onSelect: () => open({ kind: "rotateKey", apiKey: k }) }]
                : []),
              {
                type: "item",
                id: "revoke",
                label: z("revoke"),
                icon: "no-circle",
                danger: true,
                onSelect: () =>
                  open({
                    kind: "confirm",
                    title: z("revokeKey", { name: k.name }),
                    description: z("revokeHint"),
                    action: z("revoke"),
                    danger: true,
                    run: () => call(`/zen/api-keys/${encodeURIComponent(k.id)}/revoke`, "POST", {}, [apiKeysAtom]),
                  }),
              },
            ];
          }
          : undefined}
      />
    </Page>
  );
}
