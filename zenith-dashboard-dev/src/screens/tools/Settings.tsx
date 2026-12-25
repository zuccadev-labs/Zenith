import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { type KeyboardEvent, useState } from "react";
import { Alert, Button, CodeBlock, IconButton, useToast } from "@zuccadev-labs/zuix/zui";
import { useAction } from "@core/ui/use-action";
import {
  appAtom,
  canShareAtom,
  classPreferencesAtom,
  dialogAtom,
  localCountAtom,
  moveToZenithAtom,
  pressed,
  SHORTCUT_IDS,
  type ShortcutId,
  shortcutOf,
  SHORTCUTS,
  shortcutsAtom,
  spell,
  unsignedAtom,
} from "../../state";
import { insight } from "../../i18n/insight";
import { Page } from "../../ui/Page";
import { download } from "../browser/export";

/** What is about the dashboard itself in this app: where it keeps things, its shortcuts and what to paste in its configuration. */
export default function Settings() {
  const t = insight.useText();
  return (
    <Page title={t("settings")}>
      <Storage />
      <Shortcuts />
      <Preferences />
    </Page>
  );
}

function Storage() {
  const t = insight.useText();
  const { toast } = useToast();
  const app = useAtomValue(appAtom)!;
  const canShare = useAtomValue(canShareAtom);
  const count = useAtomValue(localCountAtom);
  const move = useSetAtom(moveToZenithAtom);
  const unsigned = useAtomValue(unsignedAtom).length;
  const open = useSetAtom(dialogAtom);
  const run = useAction(async () => {
    if (await move()) toast({ title: t("moved", { count }), intent: "success" });
  });
  return (
    <section className="page__section">
      <h2 className="section__title">{t("storage")}</h2>
      <p className="muted page__intro">{t(app.settings ? "storageZenith" : "storageHere")}</p>
      {app.settings && !canShare ? <p className="muted page__intro">{t("storageRead")}</p> : null}
      {app.settings && canShare && count
        ? (
          <Alert tone="info" actions={<Button size="sm" loading={run.busy} onClick={() => void run.start()}>{t("move", { count })}</Button>}>
            {t("moveHint", { count })}
          </Alert>
        )
        : null}
      {unsigned
        ? (
          <Alert
            tone="warning"
            title={t("unsignedTitle", { count: unsigned })}
            actions={<Button size="sm" onClick={() => open({ kind: "unsigned" })}>{t("unsignedReview")}</Button>}
          >
            {t("unsignedHint")}
          </Alert>
        )
        : null}
    </section>
  );
}

function Shortcuts() {
  const t = insight.useText();
  const [all, set] = useAtom(shortcutsAtom);
  const [taught, setTaught] = useState<{ id: ShortcutId; taken?: ShortcutId }>();
  const teach = (id: ShortcutId) => (e: KeyboardEvent) => {
    if (taught?.id !== id || e.key === "Tab") return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") return setTaught(undefined);
    const now = pressed(e.nativeEvent);
    if (!now) return;
    const taken = shortcutOf(all, now);
    if (taken && taken !== id) return setTaught({ id, taken });
    set(id, now);
    setTaught(undefined);
  };
  return (
    <section className="page__section">
      <h2 className="section__title">{t("shortcuts")}</h2>
      <p className="muted page__intro">{t("shortcutsHint")}</p>
      <ul className="plain pieces keys">
        {SHORTCUT_IDS.map((id) => {
          const now = all[id];
          const asking = taught?.id === id;
          const name = t(id);
          const first = SHORTCUTS[id];
          const isFirst = !!now && spell(now) === spell(first);
          return (
            <li key={id}>
              <span className="stack">
                <span>{name}</span>
                {asking ? <span className="muted" role="status">{taught.taken ? t("shortcutTaken", { name: t(taught.taken) }) : t("shortcutPress")}</span> : null}
              </span>
              <Button
                size="sm"
                aria-pressed={asking}
                aria-label={`${name}: ${now ? spell(now) : t("shortcutOff")}`}
                onClick={() => setTaught(asking ? undefined : { id })}
                onKeyDown={teach(id)}
                onBlur={() => asking && setTaught(undefined)}
              >
                {asking ? "…" : now ? <kbd>{spell(now)}</kbd> : t("shortcutOff")}
              </Button>
              <IconButton size="sm" icon="arrow-path" label={t("shortcutReset", { name })} disabled={isFirst} onClick={() => set(id, undefined)} />
              <IconButton size="sm" icon="trash" label={t("shortcutRemove", { name })} disabled={!now} onClick={() => set(id, null)} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Preferences() {
  const t = insight.useText();
  const app = useAtomValue(appAtom)!;
  const all = useAtomValue(classPreferencesAtom);
  const some = Object.entries(all).filter(([, v]) => Object.keys(v).length);
  const code = JSON.stringify(Object.fromEntries(some), null, 2);
  return (
    <section className="page__section">
      <h2 className="section__title">{t("classPreferences")}</h2>
      <p className="muted page__intro">{t(some.length ? "classPreferencesHint" : "classPreferencesNone")}</p>
      {some.length
        ? (
          <>
            <CodeBlock code={code} language="json" maxHeight="24rem" label={t("classPreferences")} copyLabel={t("copyJson")} copiedLabel={t("copiedJson")} />
            <Button icon="arrow-down-tray" onClick={() => download(`${app.slug}-preferences.json`, [code], "application/json")}>{t("downloadJson")}</Button>
          </>
        )
        : null}
    </section>
  );
}
