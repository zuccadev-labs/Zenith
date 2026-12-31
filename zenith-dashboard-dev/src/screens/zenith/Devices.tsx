import { useAtomValue, useSetAtom } from "jotai";
import { Button } from "@zuccadev-labs/zuix/zui";
import { canWriteAtom, type Device, devicesAtom } from "../../state";
import { tools } from "../../i18n/tools";
import { zen } from "../../i18n/zenith";
import { Page, Refresh } from "../../ui/Page";
import { useDates } from "../tools/format";
import { Listing, useCall, useOpen } from "./parts";

export default function Devices() {
  const z = zen.useText();
  const t = tools.useText();
  const { date } = useDates();
  const reload = useSetAtom(devicesAtom);
  const canWrite = useAtomValue(canWriteAtom);
  const open = useOpen();
  const call = useCall();
  const newToken = (d: Device) =>
    open({
      kind: "confirm",
      title: z("rotateDevice", { name: d.name }),
      description: z("rotateDeviceHint"),
      action: z("newToken"),
      danger: true,
      run: async () => {
        const { deviceToken } = await call<{ deviceToken: string }>(`/iot/devices/${encodeURIComponent(d.deviceId)}/token`, "POST", {});
        return { kind: "secret", title: z("yourToken"), value: deviceToken };
      },
    });
  return (
    <Page
      title={z("section_devices")}
      actions={
        <>
          <Refresh onClick={reload} />
          {canWrite ? <Button variant="primary" icon="plus" onClick={() => open({ kind: "device" })}>{z("newDevice")}</Button> : null}
        </>
      }
    >
      <Listing
        atom={devicesAtom}
        caption={z("section_devices")}
        rowKey={(d) => d.deviceId}
        nameOf={(d) => d.name}
        empty={{ icon: "computer-desktop", title: z("noDevices"), description: z("noDevicesHint") }}
        menu={canWrite ? (d) => [{ type: "item", id: "token", label: z("newToken"), icon: "key", onSelect: () => newToken(d) }] : undefined}
        columns={[
          {
            key: "name",
            header: t("name"),
            render: (d) => (
              <span className="stack">
                <span translate="no">{d.name}</span>
                <code className="muted" translate="no">{d.deviceId}</code>
              </span>
            ),
          },
          { key: "type", header: z("deviceType"), render: (d) => <span translate="no">{d.type}</span> },
          { key: "seen", header: z("lastReading"), render: (d) => date(d.lastSeen) },
        ]}
      />
    </Page>
  );
}
