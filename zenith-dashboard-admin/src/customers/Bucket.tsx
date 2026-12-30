/** The bucket a customer brings for its files: where it is and its key, which goes in and never comes back. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Button, ConfirmDialog, Field, Input, Item, ItemGroup, PasswordInput, useToast } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { Loaded } from "../ui/Loaded";
import { useQuickTask } from "../ui/use-task";
import { allowsAtom, type Bucket, type Customer, customerBucketAtom, customerPath, goodHost, tidyUrl } from "./data";
import { customerTexts } from "./texts";

/** What goes in as it is written, without the browser's help. */
const literal = { autoComplete: "off", autoCapitalize: "none", autoCorrect: "off", spellCheck: false } as const;

function BucketForm({ customer, set, onClose }: { customer: Customer; set: Bucket | null; onClose: () => void }) {
  const t = customerTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const reload = useSetAtom(customerBucketAtom);
  const [address, setAddress] = useState(set?.endpoint ?? "");
  const [bucketText, setBucket] = useState(set?.bucket ?? "");
  const [regionText, setRegion] = useState(set?.region ?? "");
  const [keyIdText, setKeyId] = useState("");
  const [secretText, setSecret] = useState("");
  const [tried, setTried] = useState(false);
  const endpoint = tidyUrl(address), bucket = bucketText.trim(), region = regionText.trim();
  const accessKeyId = keyIdText.trim(), secretAccessKey = secretText.trim();
  // One the operator allowed by hand may be private and without TLS: it stays as it is.
  const badAddress = !!endpoint && endpoint !== set?.endpoint && !goodHost(endpoint);
  const badBucket = !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket);
  const noRegion = !endpoint && !region;
  const same = !!set && set.bucket === bucket && (set.endpoint ?? "") === endpoint;
  // Its two parts go together: one alone would be mixed with the one it has.
  const keyNeeded = !same || !!accessKeyId || !!secretAccessKey;
  const missing = (part: string) => tried && keyNeeded && !part ? t(set ? "bucketKeyAgain" : "requiredField") : undefined;
  return (
    <Ask
      title={t("bucketTitle", { name: customer.name })}
      hint={t("bucketHint")}
      action={t("save")}
      size="md"
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (badAddress || badBucket || noRegion || (keyNeeded && !(accessKeyId && secretAccessKey))) return;
        await zenith.call(customerPath(customer.tenantId, "/bucket"), {
          method: "PUT",
          body: {
            bucket,
            ...(endpoint ? { endpoint } : {}),
            ...(region ? { region } : {}),
            ...(accessKeyId ? { accessKeyId, secretAccessKey } : {}),
            // Not on this screen, and leaving it out would change it.
            ...(same && set?.pathStyle !== undefined ? { pathStyle: set.pathStyle } : {}),
          },
        });
        toast({ title: t("bucketSaved", { name: customer.name }), intent: "success" });
        onClose();
        reload();
      }}
    >
      <Field label={t("bucketAddress")} hint={t("bucketAddressHint")} error={tried && badAddress ? t("bucketBadAddress") : undefined}>
        <Input name="address" type="url" maxLength={300} {...literal} value={address} onChange={(e) => setAddress(e.target.value)} />
      </Field>
      <Field label={t("bucketName")} required error={tried && badBucket ? t(bucket ? "bucketBadName" : "requiredField") : undefined}>
        <Input name="bucket" maxLength={63} {...literal} value={bucketText} onChange={(e) => setBucket(e.target.value)} />
      </Field>
      <Field label={t("bucketRegion")} hint={t("bucketRegionHint")} error={tried && noRegion ? t("requiredField") : undefined}>
        <Input name="region" maxLength={40} {...literal} value={regionText} onChange={(e) => setRegion(e.target.value)} />
      </Field>
      <Field label={t("bucketKeyId")} hint={same ? t("bucketKept") : undefined} required={keyNeeded} error={missing(accessKeyId)}>
        <Input name="keyId" maxLength={512} {...literal} value={keyIdText} onChange={(e) => setKeyId(e.target.value)} />
      </Field>
      <Field
        label={t("bucketSecret")}
        hint={same ? `${t("bucketKept")} ${t("bucketSecretHint")}` : t("bucketSecretHint")}
        required={keyNeeded}
        error={missing(secretAccessKey)}
      >
        {/* "new-password": with "off" the browser may put the person's own password here, and it would go to the server. */}
        <PasswordInput name="secret" maxLength={512} autoComplete="new-password" value={secretText} onChange={(e) => setSecret(e.target.value)} />
      </Field>
    </Ask>
  );
}

export function CustomerBucketPanel({ customer }: { customer: Customer }) {
  const t = customerTexts.useText();
  const c = texts.useText();
  const f = useFormat();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const allows = useAtomValue(allowsAtom);
  const own = useAtomValue(customerBucketAtom);
  const reload = useSetAtom(customerBucketAtom);
  const [doing, setDoing] = useState<"set" | "remove" | null>(null);
  const { name } = customer;
  const remove = useQuickTask(async () => {
    await zenith.call(customerPath(customer.tenantId, "/bucket"), { method: "DELETE" });
    toast({ title: t("bucketRemoved", { name }), intent: "success" });
    reload();
  });
  // Not for this person, or this server does not let customers bring one.
  if (own.data === null) return null;
  const set = own.data?.connection;
  return (
    <section className="panel">
      <div className="panel__head">
        <h2>{t("bucket")}</h2>
        {allows.customers && own.data
          ? (
            <div className="dash-row">
              <Button size="sm" onClick={() => setDoing("set")}>{t(set ? "change" : "aiSetUp")}</Button>
              {set ? <Button size="sm" variant="ghost" loading={remove.busy} onClick={() => setDoing("remove")}>{t("aiRemove")}</Button> : null}
            </div>
          )
          : null}
      </div>
      <Loaded of={own} reload={reload} rows={1}>
        {() =>
          set
            ? (
              <ItemGroup aria-label={t("bucket")}>
                <Item
                  size="sm"
                  title={set.bucket}
                  description={[
                    [set.endpoint ?? "AWS S3", set.region].filter(Boolean).join(", "),
                    set.updatedAt ? t("aiSince", { day: f.day(set.updatedAt) }) : "",
                  ].filter(Boolean).join(". ")}
                />
              </ItemGroup>
            )
            : <p className="quiet">{t("noBucket")} {t("noBucketHint")}</p>}
      </Loaded>
      {doing === "set" && own.data ? <BucketForm customer={customer} set={own.data.connection} onClose={() => setDoing(null)} /> : null}
      <ConfirmDialog
        open={doing === "remove"}
        onOpenChange={(o) => o || setDoing(null)}
        intent="danger"
        title={t("bucketRemoveTitle", { name })}
        description={t("bucketRemoveHint")}
        confirmLabel={t("aiRemove")}
        cancelLabel={c("cancel")}
        onConfirm={() => void remove.start()}
      />
    </section>
  );
}
