/** The versions of each app: which are out, for how many computers, and which are not given any more. */
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useState } from "react";
import { Badge, Button, DataTable, EmptyState, Field, Input, Pagination, useToast } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { useMoment } from "../books/show";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { zenithAtom } from "../state";
import { PAGE } from "../ui/list";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { Search } from "../ui/Search";
import { APPS, appsAtom, appsViewAtom, type CatalogueApp, mayPublishAtom, type Release } from "./data";
import { appsTexts } from "./texts";

type Act = "publish" | "change" | "withdraw";

function Change({ release, act, onClose }: { release: Release; act: Act; onClose: () => void }) {
  const t = appsTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const reload = useSetAtom(appsAtom);
  const [percent, setPercent] = useState(String(release.rolloutPercent));
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const good = /^\d{1,3}$/.test(percent.trim()) && Number(percent) <= 100;
  const which = { version: release.version, platform: release.platform === "any" ? t("anyPlatform") : release.platform };
  const at = `${APPS}/releases/${encodeURIComponent(release.releaseId)}`;
  return (
    <Ask
      title={t(`${act}Of`, which)}
      hint={t(`${act}Hint`)}
      action={t(act === "change" ? "save" : act)}
      danger={act === "withdraw"}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (act === "withdraw") await zenith.call(at, { method: "DELETE", query: { reason: reason.trim() || undefined } });
        else if (good) await zenith.call(at, { method: "PUT", body: { rolloutPercent: Number(percent) } });
        else return;
        toast({ title: t(`done_${act}`, which), intent: "success" });
        reload();
        onClose();
      }}
    >
      {act === "withdraw"
        ? <Field label={t("reason")} hint={t("reasonHint")}><Input name="reason" maxLength={500} autoComplete="off" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        : (
          <Field label={`${t("reaches")} (%)`} hint={t("reachesHint")} required error={tried && !good ? t("reachesBad") : undefined}>
            <Input name="percent" inputMode="numeric" autoComplete="off" value={percent} onChange={(e) => setPercent(e.target.value)} />
          </Field>
        )}
    </Ask>
  );
}

function Versions({ app, ask }: { app: CatalogueApp; ask: (release: Release, act: Act) => void }) {
  const t = appsTexts.useText();
  const { locale } = useFormat();
  const moment = useMoment();
  const may = useAtomValue(mayPublishAtom);
  const { releases, releasesTotal } = app;
  return (
    <section className="panel">
      <div className="dash-row">
        <h2 translate="no">{app.name}</h2>
        {app.active ? null : <Badge>{t("hidden")}</Badge>}
      </div>
      <p className="quiet">{app.description || <span translate="no">{app.appId}</span>}</p>
      {releases.length
        ? (
          <div className="book">
            <DataTable
              framed
              caption={t("versions", { name: app.name })}
              captionHidden
              locale={locale}
              rows={releases}
              rowKey={(r) => r.releaseId}
              columns={[
                {
                  key: "version",
                  header: t("version"),
                  pinned: "start",
                  render: (r) => (
                    <span className="book__name">
                      <span className="dash-row"><span translate="no">{r.version}</span>{r.channel === "beta" ? <Badge tone="info">{t("beta")}</Badge> : null}</span>
                      {r.notes ? <span className="quiet under">{r.notes}</span> : null}
                    </span>
                  ),
                },
                { key: "platform", header: t("platform"), render: (r) => r.platform === "any" ? t("anyPlatform") : <span translate="no">{r.platform}</span> },
                {
                  key: "state",
                  header: t("state"),
                  render: (r) => (
                    <span className="book__about">
                      <Badge tone={r.yanked ? "danger" : r.status === "published" ? "success" : "neutral"}>{t(r.yanked ? "withdrawn" : r.status)}</Badge>
                      {r.publishedAt ? <span className="quiet under">{moment(r.publishedAt)}</span> : null}
                    </span>
                  ),
                },
                { key: "reaches", header: t("reaches"), align: "end", render: (r) => r.yanked || r.status !== "published" ? <span className="quiet">–</span> : <span className="figure">{r.rolloutPercent} %</span> },
                ...(may
                  ? [{
                    key: "do",
                    header: <span className="z-sr-only">{t("actions")}</span>,
                    align: "end" as const,
                    render: (r: Release) => {
                      if (r.yanked) return null;
                      const which = { version: r.version, platform: r.platform === "any" ? t("anyPlatform") : r.platform };
                      const main = r.status === "published" ? "change" : "publish";
                      return (
                        <span className="dash-row">
                          <Button size="sm" aria-label={t(`${main}Of`, which)} onClick={() => ask(r, main)}>{t(main)}</Button>
                          <Button size="sm" variant="ghost" aria-label={t("withdrawOf", which)} onClick={() => ask(r, "withdraw")}>{t("withdraw")}</Button>
                        </span>
                      );
                    },
                  }]
                  : []),
              ]}
            />
          </div>
        )
        : <p>{t("noVersions")}</p>}
      {releasesTotal > releases.length ? <p className="quiet">{t("older", { shown: releases.length, n: releasesTotal })}</p> : null}
    </section>
  );
}

export default function AppsPage() {
  const t = appsTexts.useText();
  const c = texts.useText();
  const [view, setView] = useAtom(appsViewAtom);
  const list = useAtomValue(appsAtom);
  const reload = useSetAtom(appsAtom);
  const [asked, setAsked] = useState<{ release: Release; act: Act } | null>(null);
  const find = useCallback((q: string) => setView({ q }), [setView]);
  return (
    <Screen wide title={c("apps")} actions={<Button icon="arrow-path" onClick={reload}>{t("refresh")}</Button>}>
      <div className="filters"><Search value={view.q} label={t("find")} onChange={find} /></div>
      <Loaded of={list} reload={reload} rows={6}>
        {({ results, count }) =>
          results.length
            ? (
              <div className="stack">
                {results.map((app) => <Versions key={app.appId} app={app} ask={(release, act) => setAsked({ release, act })} />)}
                {count > PAGE ? <Pagination page={view.page} pageCount={Math.ceil(count / PAGE)} onPageChange={(page) => setView({ page })} /> : null}
              </div>
            )
            : <EmptyState icon={view.q ? "magnifying-glass" : "squares-2x2"} headingLevel={2} title={t(view.q ? "noMatch" : "noApps")} description={t(view.q ? "noMatchHint" : "noAppsHint")} />}
      </Loaded>
      {asked ? <Change key={asked.release.releaseId + asked.act} {...asked} onClose={() => setAsked(null)} /> : null}
    </Screen>
  );
}
