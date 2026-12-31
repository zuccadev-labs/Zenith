/** The computers people use the apps on, and the order to update one. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useState } from "react";
import { Badge, Button, EmptyState, Field, NativeSelect, useToast } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { useMoment } from "../books/show";
import { texts } from "../i18n";
import { can } from "../permissions";
import { permissionsAtom, zenithAtom } from "../state";
import { useLinks } from "../ui/links";
import { ListTable } from "../ui/ListTable";
import { Screen } from "../ui/Screen";
import { type Device, DEVICES, devicesAtom, devicesViewAtom, mayUpdateAtom } from "./data";
import { appsTexts } from "./texts";

function Update({ device, onClose }: { device: Device; onClose: () => void }) {
  const t = appsTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const [appId, setAppId] = useState(device.apps[0]!.appId);
  return (
    <Ask
      title={t("updateOf", { name: device.name })}
      hint={t("updateHint")}
      action={t("update")}
      onClose={onClose}
      run={async () => {
        const channel = device.apps.find((a) => a.appId === appId)?.channel;
        await zenith.call(`${DEVICES}/${encodeURIComponent(device.objectId)}/update`, { method: "POST", body: { appId, ...(channel ? { channel } : {}) } });
        toast({ title: t("ordered", { name: device.name }), intent: "success" });
        onClose();
      }}
    >
      <Field label={t("app")}>
        <NativeSelect
          name="app"
          value={appId}
          onChange={(e) => setAppId(e.target.value)}
          options={device.apps.map((a) => ({ value: a.appId, label: [a.appId, a.version].filter(Boolean).join(" ") }))}
        />
      </Field>
    </Ask>
  );
}

export default function DevicesPage() {
  const t = appsTexts.useText();
  const c = texts.useText();
  const moment = useMoment();
  const links = useLinks();
  const seePeople = can(useAtomValue(permissionsAtom), "users:read");
  const may = useAtomValue(mayUpdateAtom);
  const [view, setView] = useAtom(devicesViewAtom);
  const list = useAtomValue(devicesAtom);
  const reload = useSetAtom(devicesAtom);
  const [asked, setAsked] = useState<Device | null>(null);
  const goTo = useCallback((page: number) => setView({ page }), [setView]);
  return (
    <Screen wide title={c("devices")} actions={<Button icon="arrow-path" onClick={reload}>{t("refresh")}</Button>}>
      <div className="filters">
        <Field label={t("show")}>
          <NativeSelect
            name="revoked"
            value={view.revoked}
            onChange={(e) => setView({ revoked: e.target.value })}
            options={[{ value: "", label: t("inUse") }, { value: "true", label: t("all") }]}
          />
        </Field>
      </div>
      <ListTable
        list={list}
        reload={reload}
        page={view.page}
        onPage={goTo}
        caption={c("devices")}
        rowKey={(d) => d.objectId}
        empty={<EmptyState icon="computer-desktop" headingLevel={2} title={t("noDevices")} description={t("noDevicesHint")} />}
        columns={[
          {
            key: "device",
            header: t("device"),
            pinned: "start",
            render: (d) => (
              <span className="book__name">
                <span translate="no">{d.name}</span>
                <span className="quiet under" translate="no">{d.platform} {d.arch}</span>
              </span>
            ),
          },
          {
            key: "owner",
            header: t("owner"),
            render: ({ owner }) => {
              const name = owner.username ?? owner.email ?? owner.userId;
              return seePeople ? <a className="z-link" {...links.to(`people/${encodeURIComponent(owner.userId)}`)}>{name}</a> : name;
            },
          },
          {
            key: "apps",
            header: t("installed"),
            render: (d) =>
              d.apps.length
                ? <span className="book__name" translate="no">{d.apps.map((a) => <span key={a.appId}>{[a.appId, a.version].filter(Boolean).join(" ")}</span>)}</span>
                : <span className="quiet">{t("nothing")}</span>,
          },
          {
            key: "seen",
            header: t("seen"),
            render: (d) => d.revoked ? <Badge tone="danger">{t("revoked")}</Badge> : d.online ? <Badge tone="success">{t("online")}</Badge> : <span className="figure">{d.lastSeenAt ? moment(d.lastSeenAt) : t("never")}</span>,
          },
          ...(may
            ? [{
              key: "do",
              header: <span className="z-sr-only">{t("actions")}</span>,
              align: "end" as const,
              render: (d: Device) => d.revoked || !d.apps.length ? null : <Button size="sm" aria-label={t("updateOf", { name: d.name })} onClick={() => setAsked(d)}>{t("update")}</Button>,
            }]
            : []),
        ]}
      />
      {asked ? <Update key={asked.objectId} device={asked} onClose={() => setAsked(null)} /> : null}
    </Screen>
  );
}
