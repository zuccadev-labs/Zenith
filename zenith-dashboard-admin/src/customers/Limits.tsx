/** The limits of a plan or of a licence: each one follows what is below it, has an amount of its own, or has none. */
import { useState } from "react";
import { Field, NativeSelect } from "@zuccadev-labs/zuix/zui";
import { useFormat } from "../format";
import { Figure } from "../ui/Figure";
import { caps, limitName } from "./show";
import type { Limits, MicroApp } from "./data";
import { customerTexts } from "./texts";

/** What was chosen for a limit: `undefined` follows what is below; an amount not written yet is `NaN`. */
type Own = Record<string, number | null | undefined>;

export function useLimits({ app, base, start, lift, from }: {
  app: MicroApp | undefined;
  /** What each limit is worth without a change. */
  base: Limits;
  start: Limits;
  /** Whether this person may take a limit away. */
  lift: boolean;
  /** Whose the limit is when nothing is changed. */
  from: "asPlan" | "asDeclared";
}) {
  const t = customerTexts.useText();
  const f = useFormat();
  const [own, setOwn] = useState<Own>(() => Object.fromEntries(caps(start)));
  const [tried, setTried] = useState(false);
  const schema = app?.limitsSchema ?? {};
  // A plan may only change the limits the app describes; a licence, also the others of its plan.
  const names = [...new Set([...Object.keys(schema), ...(from === "asPlan" ? caps(base).map(([n]) => n) : []), ...Object.keys(own)])];
  const wrongOf = (name: string): string | undefined => {
    const n = own[name];
    if (n === undefined || n === null) return undefined;
    const min = schema[name]?.min ?? 0;
    if (Number.isNaN(n)) return t("badAmount");
    if (n < min) return t("least", { min: f.number(min) });
    // To give more than the plan does is to take its limit away: Zenith asks for the same permission.
    const most = typeof base[name] === "number" ? (base[name] as number) : 1e9;
    return !lift && n > most && n !== start[name] ? t("most", { max: f.number(most) }) : undefined;
  };
  const told = (n: unknown) => (typeof n === "number" ? f.number(n) : t("noLimit").toLocaleLowerCase(f.locale));
  const others = Object.entries(start).filter(([name]) => !caps(start).some(([n]) => n === name));
  return {
    /** Whether everything is right; what is not, is told from now on. */
    check: () => (setTried(true), names.every((n) => !wrongOf(n))),
    /** All that has to be kept, with the settings nobody edits here. */
    value: (): Limits => ({ ...Object.fromEntries(others), ...Object.fromEntries(Object.entries(own).filter(([, n]) => n !== undefined)) }),
    fields: (
      <fieldset className="plain limit-fields">
        <legend>{t("limits")}</legend>
        {names.map((name) => {
          const n = own[name];
          const label = limitName(t, name, schema[name]);
          const mode = n === undefined ? "base" : n === null ? "none" : "own";
          return (
            <div key={name} className="limit-field">
              <Field label={label} hint={schema[name]?.label === label ? schema[name]?.description : undefined}>
                <NativeSelect
                  block
                  name={name}
                  value={mode}
                  onChange={(e) =>
                    setOwn({
                      ...own,
                      [name]: e.target.value === "base"
                        ? undefined
                        : e.target.value === "none"
                        ? null
                        : typeof base[name] === "number"
                        ? (base[name] as number)
                        : NaN,
                    })}
                  options={[
                    { value: "base", label: t(from, { value: told(base[name]) }) },
                    { value: "own", label: t("ownAmount") },
                    ...(lift || mode === "none" ? [{ value: "none", label: t("noLimit") }] : []),
                  ]}
                />
              </Field>
              {mode === "own"
                ? (
                  <Field label={t("amount", { limit: label.toLocaleLowerCase(f.locale) })} required error={tried ? wrongOf(name) : undefined}>
                    <Figure
                      kind={schema[name]?.type === "number" ? "units" : "whole"}
                      name={`${name}-amount`}
                      value={Number.isNaN(n) ? null : n!}
                      onChange={(v) => setOwn({ ...own, [name]: v ?? NaN })}
                    />
                  </Field>
                )
                : null}
            </div>
          );
        })}
        {others.length ? <p className="quiet">{t("otherSettings")}</p> : null}
      </fieldset>
    ),
  };
}
