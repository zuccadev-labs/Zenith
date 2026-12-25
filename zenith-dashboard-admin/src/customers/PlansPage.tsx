/** What each plan of each app allows, and the changes the business makes to it. */
import { atom, useAtomValue, useSetAtom } from "jotai";
import { useState } from "react";
import { Badge, Button, EmptyState, Skeleton, Table, useToast } from "@zuccadev-labs/zuix/zui";
import { resourceAtom } from "@core/state/resource";
import { Ask } from "../books/Ask";
import { useFormat } from "../format";
import { texts } from "../i18n";
import { ownerOf, zenithAtom } from "../state";
import { Loaded } from "../ui/Loaded";
import { Screen } from "../ui/Screen";
import { allowsAtom, appsAtom, type MicroApp, planPath } from "./data";
import { useLimits } from "./Limits";
import { LimitList } from "./show";
import { customerTexts } from "./texts";

const openAtom = atom<{ app: string; plan: string } | null>(null);
/** How many customers a change would reach, counted when somebody is about to make it. */
const reachAtom = resourceAtom<number>((get, signal) => {
  const open = get(openAtom);
  return open
    ? get(zenithAtom)?.call<{ affected: number }>(planPath(open.app, open.plan), { signal }).then((r) => r.affected)
    : undefined;
}, (get) => `${ownerOf(get)}\0${JSON.stringify(get(openAtom))}`);

function Reach() {
  const t = customerTexts.useText();
  const reach = useAtomValue(reachAtom);
  return reach.data === undefined ? reach.status === "error" ? null : <Skeleton width="80%" height={20} /> : <>{t("reaches", { n: reach.data })}</>;
}

interface Asked {
  app: MicroApp;
  plan: string;
  onClose: () => void;
}
function EditPlan({ app, plan, onClose }: Asked) {
  const t = customerTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const reload = useSetAtom(appsAtom);
  const limits = useLimits({ app, base: app.declaredPlans[plan] ?? {}, start: app.overrides[plan] ?? {}, lift: true, from: "asDeclared" });
  return (
    <Ask
      title={t("planOf", { plan, app: app.name ?? app.id })}
      hint={<Reach />}
      action={t("save")}
      onClose={onClose}
      run={async () => {
        if (!limits.check()) return;
        const value = limits.value();
        // Nothing of its own left: it is the plan of the app again.
        if (Object.keys(value).length) await zenith.call(planPath(app.id, plan), { method: "PUT", body: { limits: value } });
        else if (app.overrides[plan]) await zenith.call(planPath(app.id, plan), { method: "DELETE" });
        toast({ title: t("planSaved"), intent: "success" });
        onClose();
        reload();
      }}
    >
      {limits.fields}
    </Ask>
  );
}
function RestorePlan({ app, plan, onClose }: Asked) {
  const t = customerTexts.useText();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const reload = useSetAtom(appsAtom);
  return (
    <Ask
      title={t("restoreTitle", { plan })}
      hint={<>{t("restoreHint")} <Reach /></>}
      action={t("restore")}
      onClose={onClose}
      run={async () => {
        await zenith.call(planPath(app.id, plan), { method: "DELETE" });
        toast({ title: t("restored"), intent: "success" });
        onClose();
        reload();
      }}
    />
  );
}

function App({ app, only }: { app: MicroApp; only: boolean }) {
  const t = customerTexts.useText();
  const f = useFormat();
  const allows = useAtomValue(allowsAtom);
  const setOpen = useSetAtom(openAtom);
  const [doing, setDoing] = useState<{ what: "edit" | "restore"; plan: string } | null>(null);
  const start = (what: "edit" | "restore", plan: string) => () => {
    setOpen({ app: app.id, plan });
    setDoing({ what, plan });
  };
  const close = () => setDoing(null);
  const plans = Object.keys(app.plans);
  const name = app.name ?? app.id;
  return (
    <section className="panel">
      {only ? null : <h2>{name}</h2>}
      {plans.length
        ? (
          <Table caption={name} captionHidden={!only} framed>
            <thead>
              <tr>
                <th scope="col">{t("plan")}</th>
                <th scope="col">{t("limits")}</th>
                {allows.plans ? <th scope="col"><span className="z-sr-only">{t("actions")}</span></th> : null}
              </tr>
            </thead>
            <tbody>
              {plans.map((plan) => (
                <tr key={plan}>
                  <th scope="row">
                    <span className="dash-row">
                      {plan}
                      {app.overrides[plan] ? <Badge tone="info">{t("changedPlan")}</Badge> : null}
                    </span>
                  </th>
                  <td><LimitList limits={app.plans[plan]} app={app} number={f.number} /></td>
                  {allows.plans
                    ? (
                      <td className="end">
                        <span className="dash-row plan__do">
                          {app.overrides[plan]
                            ? <Button size="sm" variant="ghost" aria-label={`${t("restore")}, ${plan}`} onClick={start("restore", plan)}>{t("restore")}</Button>
                            : null}
                          <Button size="sm" aria-label={`${t("edit")}, ${plan}`} onClick={start("edit", plan)}>{t("edit")}</Button>
                        </span>
                      </td>
                    )
                    : null}
                </tr>
              ))}
            </tbody>
          </Table>
        )
        : <p className="quiet">{t("noPlans")}</p>}
      {doing?.what === "edit" ? <EditPlan app={app} plan={doing.plan} onClose={close} /> : null}
      {doing?.what === "restore" ? <RestorePlan app={app} plan={doing.plan} onClose={close} /> : null}
    </section>
  );
}

export default function PlansPage() {
  const t = customerTexts.useText();
  const c = texts.useText();
  const apps = useAtomValue(appsAtom);
  const reload = useSetAtom(appsAtom);
  return (
    <Screen title={c("plans")}>
      <Loaded of={apps} reload={reload} rows={6}>
        {(all) =>
          all.length
            ? (
              <div className="stack stack--wide">
                <p className="quiet tight">{t("plansHint")}</p>
                {all.map((app) => <App key={app.id} app={app} only={all.length === 1} />)}
              </div>
            )
            : <EmptyState icon="adjustments-horizontal" headingLevel={2} title={t("noApps")} description={t("noAppsHint")} />}
      </Loaded>
    </Screen>
  );
}
