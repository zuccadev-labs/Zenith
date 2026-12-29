/** The AI service a customer brings: which one, its model and its key, which goes in and never comes back. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Button, Combobox, ConfirmDialog, Field, Input, Item, ItemGroup, NativeSelect, PasswordInput, useToast } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { Loaded } from "../ui/Loaded";
import { useQuickTask } from "../ui/use-task";
import { allowsAtom, type Customer, type CustomerAi, customerAiAtom, customerPath, goodUrl, needsKey, tidyUrl } from "./data";
import { customerTexts } from "./texts";

function AiForm({ customer, ai: { services, connection }, onClose }: { customer: Customer; ai: CustomerAi; onClose: () => void }) {
  const t = customerTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const reload = useSetAtom(customerAiAtom);
  const [serviceId, setService] = useState(connection?.service ?? services[0]?.id ?? "");
  const [model, setModel] = useState(connection?.model ?? "");
  const [address, setAddress] = useState(connection?.baseURL ?? "");
  const [key, setKey] = useState("");
  const [tried, setTried] = useState(false);
  const service = services.find((s) => s.id === serviceId);
  // One set by the app's code may have an address the service does not need: it stays with that service.
  const withAddress = service?.needsBaseURL || (connection?.service === serviceId && !!connection.baseURL);
  const baseURL = withAddress ? tidyUrl(address) : "";
  const badAddress = withAddress && (baseURL ? !goodUrl(baseURL) : service?.needsBaseURL);
  const keyNeeded = needsKey(connection, serviceId, baseURL);
  const noKey = keyNeeded && !key.trim();
  return (
    <Ask
      title={t("aiTitle", { name: customer.name })}
      hint={t("aiHint")}
      action={t("save")}
      size="md"
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!service || !model.trim() || badAddress || noKey) return;
        await zenith.call(customerPath(customer.tenantId, "/ai"), {
          method: "PUT",
          body: {
            service: serviceId,
            model: model.trim(),
            ...(baseURL ? { baseURL } : {}),
            ...(key.trim() ? { key: key.trim() } : {}),
            // Not on this screen, and leaving them out would remove them.
            ...(connection?.limits ? { limits: connection.limits } : {}),
          },
        });
        toast({ title: t("aiSaved", { name: customer.name }), intent: "success" });
        onClose();
        reload();
      }}
    >
      <Field label={t("aiService")} required error={tried && !service ? t("requiredField") : undefined}>
        <NativeSelect
          name="service"
          value={serviceId}
          onChange={(e) => {
            setService(e.target.value);
            setModel("");
          }}
          options={services.map((s) => ({ value: s.id, label: s.name }))}
        />
      </Field>
      {withAddress
        ? (
          <Field
            label={t("aiAddress")}
            hint={t("aiAddressHint")}
            required={service?.needsBaseURL}
            error={tried && badAddress ? t(baseURL ? "aiBadAddress" : "requiredField") : undefined}
          >
            <Input
              name="address"
              type="url"
              maxLength={2048}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </Field>
        )
        : null}
      <Field label={t("aiModel")} hint={t("aiModelHint")} required error={tried && !model.trim() ? t("requiredField") : undefined}>
        <Combobox
          key={serviceId}
          value={model || null}
          options={[...new Set([...(model ? [model] : []), ...(service?.models ?? [])])].map((m) => ({ value: m, label: m }))}
          onValueChange={(m) => setModel(m ?? "")}
          allowCustomValue
        />
      </Field>
      <Field
        label={t("aiKey")}
        hint={keyNeeded ? t("aiKeyHint") : `${t("aiKeyKept")} ${t("aiKeyHint")}`}
        required={keyNeeded}
        error={tried && noKey ? t(connection ? "aiKeyAgain" : "requiredField") : undefined}
      >
        {/* "new-password": with "off" the browser may put the person's own password here, and it would go to the service. */}
        <PasswordInput name="key" maxLength={4096} autoComplete="new-password" value={key} onChange={(e) => setKey(e.target.value)} />
      </Field>
    </Ask>
  );
}

export function CustomerAiPanel({ customer }: { customer: Customer }) {
  const t = customerTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const allows = useAtomValue(allowsAtom);
  const ai = useAtomValue(customerAiAtom);
  const reload = useSetAtom(customerAiAtom);
  const [doing, setDoing] = useState<"set" | "remove" | null>(null);
  const { name } = customer;
  const remove = useQuickTask(async () => {
    await zenith.call(customerPath(customer.tenantId, "/ai"), { method: "DELETE" });
    toast({ title: t("aiRemoved", { name }), intent: "success" });
    reload();
  });
  // Not for this person, or this server does not let customers bring one.
  if (ai.data === null) return null;
  const set = ai.data?.connection;
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>{t("ai")}</h2>
        {allows.customers && ai.data
          ? (
            <div className="dash-row">
              <Button size="sm" onClick={() => setDoing("set")}>{t(set ? "change" : "aiSetUp")}</Button>
              {set ? <Button size="sm" variant="ghost" loading={remove.busy} onClick={() => setDoing("remove")}>{t("aiRemove")}</Button> : null}
            </div>
          )
          : null}
      </div>
      <Loaded of={ai} reload={reload} rows={1}>
        {(data) =>
          set
            ? (
              <ItemGroup aria-label={t("ai")}>
                <Item
                  size="sm"
                  title={`${data!.services.find((s) => s.id === set.service)?.name ?? set.service}, ${set.model}`}
                  description={[set.baseURL, set.updatedAt ? t("aiSince", { day: f.day(set.updatedAt) }) : ""].filter(Boolean).join(". ")}
                />
              </ItemGroup>
            )
            : <p className="quiet">{t("noAi")} {t("noAiHint")}</p>}
      </Loaded>
      {doing === "set" && ai.data ? <AiForm customer={customer} ai={ai.data} onClose={() => setDoing(null)} /> : null}
      <ConfirmDialog
        open={doing === "remove"}
        onOpenChange={(o) => o || setDoing(null)}
        intent="danger"
        title={t("aiRemoveTitle", { name })}
        description={t("aiRemoveHint")}
        confirmLabel={t("aiRemove")}
        cancelLabel={c("cancel")}
        onConfirm={() => void remove.start()}
      />
    </section>
  );
}
