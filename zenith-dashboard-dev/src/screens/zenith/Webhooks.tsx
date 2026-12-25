import { useAtomValue, useSetAtom } from "jotai";
import { Badge, Button, type MenuEntry } from "@zuccadev-labs/zuix/zui";
import { canWriteAtom, type Endpoint, endpointsAtom } from "../../state";
import { tools } from "../../i18n/tools";
import { zen } from "../../i18n/zenith";
import { Page, Refresh } from "../../ui/Page";
import { Listing, useCall, useOpen, useOperate } from "./parts";

const TONES = { active: "success", unverified: "warning", paused: "neutral", disabled: "danger" } as const;

export default function Webhooks() {
  const z = zen.useText();
  const t = tools.useText();
  const reload = useSetAtom(endpointsAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const open = useOpen();
  const call = useCall();
  const operate = useOperate();
  const menu = (e: Endpoint): MenuEntry[] => {
    const at = `/zen/webhooks/${e.objectId}`;
    const act = (id: string, label: string, icon: "check" | "bolt" | "pause" | "play" | "arrow-path", onSelect: () => void): MenuEntry => ({ type: "item", id, label, icon, onSelect });
    const post = (path: string, done: string) => () => void operate(`${at}/${path}`, "POST", { done, reload: [endpointsAtom] });
    const see: MenuEntry = { type: "item", id: "deliveries", label: z("deliveries"), icon: "list-bullet", onSelect: () => open({ kind: "deliveries", endpoint: e }) };
    if (!canWrite) return [see];
    return [
      see,
      ...(e.status === "unverified"
        ? [act("verify", z("verify"), "check", () =>
          void operate<{ verified: boolean; reason?: string }>(`${at}/verify`, "POST", {
            reload: [endpointsAtom],
            done: (r) => r.verified ? z("verified", { name: e.name }) : { title: z("notVerified", { reason: r.reason ?? "" }), intent: "warning" },
          }))]
        : []),
      act("test", z("sendTest"), "bolt", post("test", z("testSent"))),
      ...(e.status === "active" ? [act("pause", z("pause"), "pause", post("pause", z("done")))] : []),
      ...(e.status === "paused" || e.status === "disabled" ? [act("resume", z("resume"), "play", post("resume", z("done")))] : []),
      act("recover", z("recover"), "arrow-path", post("recover", z("done"))),
      { type: "separator" },
      { type: "item", id: "edit", label: t("edit"), icon: "pencil", onSelect: () => open({ kind: "endpoint", endpoint: e }) },
      {
        type: "item",
        id: "secret",
        label: z("rotateSecret"),
        icon: "key",
        onSelect: () =>
          open({
            kind: "confirm",
            title: z("rotateSecret"),
            description: z("rotateSecretHint"),
            action: z("rotateSecret"),
            run: async () => {
              const { secret } = await call<{ secret: string }>(`${at}/rotate-secret`, "POST", {}, [endpointsAtom]);
              return { kind: "secret", title: z("yourSecret"), value: secret };
            },
          }),
      },
      {
        type: "item",
        id: "delete",
        label: t("remove"),
        icon: "trash",
        danger: true,
        onSelect: () =>
          open({
            kind: "confirm",
            title: z("deleteEndpoint", { name: e.name }),
            description: z("deleteEndpointHint"),
            action: t("remove"),
            danger: true,
            run: () => call(at, "DELETE", undefined, [endpointsAtom]),
          }),
      },
    ];
  };
  return (
    <Page
      title={z("section_webhooks")}
      actions={
        <>
          <Refresh onClick={reload} />
          {canWrite ? <Button variant="primary" icon="plus" onClick={() => open({ kind: "endpoint" })}>{z("newEndpoint")}</Button> : null}
        </>
      }
    >
      <Listing
        atom={endpointsAtom}
        caption={z("section_webhooks")}
        rowKey={(e) => e.objectId}
        nameOf={(e) => e.name}
        empty={{ icon: "paper-airplane", title: z("noEndpoints"), description: z("noEndpointsHint") }}
        menu={menu}
        columns={[
          {
            key: "name",
            header: t("name"),
            render: (e) => (
              <span className="stack">
                <span translate="no">{e.name}</span>
                <span className="muted wrap" translate="no">{e.url}</span>
              </span>
            ),
          },
          { key: "events", header: z("events"), render: (e) => <span className="wrap" translate="no">{e.events.join(", ")}</span> },
          { key: "status", header: z("status"), render: (e) => <Badge tone={TONES[e.status] ?? "neutral"}>{TONES[e.status] ? z(`endpoint_${e.status}`) : e.status}</Badge> },
        ]}
      />
    </Page>
  );
}
