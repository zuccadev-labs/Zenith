/** How orders and invoices are numbered: a series for each, or several, with one in use. */
import { useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Alert, Badge, Button, Field, Input, Item, ItemGroup, useToast } from "@zuccadev-labs/zuix/zui";
import { texts } from "../i18n";
import { can } from "../permissions";
import { permissionsAtom, zenithAtom } from "../state";
import { Figure } from "../ui/Figure";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { useQuickTask } from "../ui/use-task";
import { Ask } from "./Ask";
import { KINDS, SERIES, type Series, seriesAtom } from "./numbering";
import { bookTexts } from "./texts";

const DIGITS = 5;

function SeriesForm({ kind, series, onClose, onDone }: {
  kind: Series["kind"];
  series?: Series;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = bookTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const [name, setName] = useState(series?.name ?? "");
  const [prefix, setPrefix] = useState(series?.prefix ?? "");
  const [start, setStart] = useState<number | null>(series?.start ?? 1);
  const [tried, setTried] = useState(false);
  const digits = series?.digits ?? DIGITS;
  const badPrefix = prefix && !/^[\p{L}\p{N}/_. -]*[\p{L}/_.-]$/u.test(prefix) ? t("badPrefix") : undefined;
  const badStart = !start || !Number.isInteger(start) || start < 1 ? t("badStart") : undefined;
  return (
    <Ask
      title={series ? t("editNamed", { name: series.name }) : t("newSeries")}
      hint={series?.used ? t("seriesUsed") : t("seriesHint")}
      action={t(series ? "save" : "create")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!name.trim() || (!series?.used && (badPrefix || badStart))) return;
        await zenith.call(series ? `${SERIES}/${encodeURIComponent(series.objectId)}` : SERIES, {
          method: series ? "PUT" : "POST",
          body: { name: name.trim(), ...(series ? {} : { kind }), ...(series?.used ? {} : { prefix, start }) },
        });
        toast({ title: t("saved"), intent: "success" });
        onDone();
      }}
    >
      <Field label={t("f_name")} hint={t("seriesNameHint")} required error={tried && !name.trim() ? t("requiredField") : undefined}>
        <Input name="name" maxLength={100} value={name} autoComplete="off" onChange={(e) => setName(e.target.value)} />
      </Field>
      {series?.used ? null : (
        <>
          <Field label={t("prefix")} hint={t("prefixHint")} error={tried ? badPrefix : undefined}>
            <Input name="prefix" maxLength={20} value={prefix} autoComplete="off" onChange={(e) => setPrefix(e.target.value)} />
          </Field>
          <Field label={t("firstNumber")} hint={t("firstNumberHint")} required error={tried ? badStart : undefined}>
            <Figure kind="whole" name="start" value={start} onChange={setStart} />
          </Field>
          {badPrefix || badStart ? null : (
            <p className="quiet" role="status">{t("firstOne", { number: `${prefix}${String(start).padStart(digits, "0")}` })}</p>
          )}
        </>
      )}
    </Ask>
  );
}

export default function NumberingPage() {
  const t = bookTexts.useText();
  const c = texts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const manages = can(useAtomValue(permissionsAtom), "erp:manage");
  const state = useAtomValue(seriesAtom);
  const reload = useSetAtom(seriesAtom);
  const [form, setForm] = useState<{ kind: Series["kind"]; series?: Series } | null>(null);
  const use = useQuickTask(async (s: Series) => {
    await zenith.call(`${SERIES}/${encodeURIComponent(s.objectId)}`, { method: "PUT", body: { isDefault: true } });
    toast({ title: t("nowInUse", { name: s.name }), intent: "success" });
    reload();
  });
  return (
    <Screen title={c("numbering")}>
      <p className="prose">{t("numberingHint")}</p>
      <Loaded of={state} reload={reload} rows={6}>
        {({ results, consecutive }) =>
          consecutive
            ? (
              <div className="account">
                {KINDS.map((kind) => (
                  <section key={kind} className="panel">
                    <div className="screen__head">
                      <h2>{t(`series_${kind}`)}</h2>
                      {manages
                        ? <Button icon="plus" aria-label={`${t("newSeries")}: ${t(`series_${kind}`)}`} onClick={() => setForm({ kind })}>{t("newSeries")}</Button>
                        : null}
                    </div>
                    <ItemGroup divided aria-label={t(`series_${kind}`)}>
                      {results.filter((s) => s.kind === kind).map((s) => (
                        <Item
                          key={s.objectId}
                          title={
                            <span className="dash-row">
                              {s.name}
                              {s.isDefault ? <Badge tone="success">{t("inUse")}</Badge> : null}
                            </span>
                          }
                          description={s.last ? t("lastAndNext", { last: s.last, next: s.next }) : t("firstOne", { number: s.next })}
                          actions={manages
                            ? (
                              <span className="dash-row">
                                {s.isDefault ? null : (
                                  <Button size="sm" disabled={use.busy} aria-label={t("useNamed", { name: s.name })} onClick={() => void use.start(s)}>
                                    {t("useSeries")}
                                  </Button>
                                )}
                                <Button size="sm" variant="ghost" aria-label={t("editNamed", { name: s.name })} onClick={() => setForm({ kind, series: s })}>
                                  {t("edit")}
                                </Button>
                              </span>
                            )
                            : undefined}
                        />
                      ))}
                    </ItemGroup>
                  </section>
                ))}
              </div>
            )
            : <Alert tone="warning">{t("notConsecutive")}</Alert>}
      </Loaded>
      {form
        ? (
          <SeriesForm
            {...form}
            onClose={() => setForm(null)}
            onDone={() => {
              setForm(null);
              reload();
            }}
          />
        )
        : null}
    </Screen>
  );
}
