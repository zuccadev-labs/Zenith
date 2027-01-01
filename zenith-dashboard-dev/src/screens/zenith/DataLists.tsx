import { useAtom, useAtomValue } from "jotai";
import { Badge, Button, type MenuEntry } from "@zuccadev-labs/zuix/zui";
import { canWriteAtom, type CustomField, type CustomObject, customObjectsAtom, type SegmentRule, segmentsAtom, type UserSegment, writeValue } from "../../state";
import { tools } from "../../i18n/tools";
import { zen, type ZenKey } from "../../i18n/zenith";
import { Loaded } from "../../ui/Page";
import { RowMenu } from "../../ui/RowMenu";
import { Listing, Rows, useCall, useOpen } from "./parts";

const objectPath = (o: CustomObject) => `/zen/metadata/objects/${encodeURIComponent(o.name)}`;

/** Groups of people by rules on their `_User`. */
export function Segments() {
  const z = zen.useText();
  const t = tools.useText();
  const canWrite = useAtomValue(canWriteAtom);
  const open = useOpen();
  const call = useCall();
  const inWords = (r: SegmentRule) =>
    r.op === "has" ? z("ruleHasRole", { role: String(r.value) }) : `${r.field} ${z(`ruleOp_${r.op}` as ZenKey)} ${writeValue(r.value)}`;
  const menu = (s: UserSegment): MenuEntry[] => [
    { type: "item", id: "who", label: z("segmentWho"), icon: "users", onSelect: () => open({ kind: "segmentPeople", segment: s }) },
    ...(canWrite
      ? [
        { type: "item", id: "edit", label: t("edit"), icon: "pencil", onSelect: () => open({ kind: "segment", segment: s }) },
        { type: "separator" },
        {
          type: "item",
          id: "delete",
          label: t("remove"),
          icon: "trash",
          danger: true,
          onSelect: () =>
            open({
              kind: "confirm",
              title: z("deleteSegment", { name: s.name }),
              description: z("deleteSegmentHint"),
              action: t("remove"),
              danger: true,
              run: () => call(`/segments/${encodeURIComponent(s.name)}`, "DELETE", undefined, [segmentsAtom]),
            }),
        },
      ] satisfies MenuEntry[]
      : []),
  ];
  return (
    <>
      <p className="muted page__intro">{z("segmentsHint")}</p>
      {canWrite ? <div className="page__bar"><Button variant="primary" icon="plus" onClick={() => open({ kind: "segment" })}>{z("newSegment")}</Button></div> : null}
      <Listing
        atom={segmentsAtom}
        caption={z("tab_segments")}
        rowKey={(s) => s.name}
        empty={{ icon: "users", title: z("noSegments") }}
        menu={menu}
        columns={[
          {
            key: "name",
            header: t("name"),
            render: (s) => (
              <span className="stack">
                <code translate="no">{s.name}</code>
                {s.description ? <span className="muted wrap">{s.description}</span> : null}
              </span>
            ),
          },
          {
            key: "rules",
            header: z("segmentRules"),
            render: (s) => (s.rules.length ? <span className="stack">{s.rules.map((r, i) => <span key={i} className="wrap">{inWords(r)}</span>)}</span> : z("everyone")),
          },
        ]}
      />
    </>
  );
}

/** The classes made while the server runs, each with its fields. */
export function Objects() {
  const z = zen.useText();
  const canWrite = useAtomValue(canWriteAtom);
  const open = useOpen();
  const [objects, reload] = useAtom(customObjectsAtom);
  return (
    <>
      <p className="muted page__intro">{z("objectsHint")}</p>
      {canWrite ? <div className="page__bar"><Button variant="primary" icon="plus" onClick={() => open({ kind: "customObject" })}>{z("newObject")}</Button></div> : null}
      <Loaded of={objects} reload={reload}>
        {(all) => (all.length ? all.map((o) => <Fields key={o.name} object={o} />) : <Rows rows={all} caption={z("tab_objects")} columns={[]} rowKey={(o) => o.name} empty={{ icon: "table-cells", title: z("noObjects") }} />)}
      </Loaded>
    </>
  );
}

function Fields({ object }: { object: CustomObject }) {
  const z = zen.useText();
  const t = tools.useText();
  const canWrite = useAtomValue(canWriteAtom);
  const open = useOpen();
  const call = useCall();
  const remove = (title: string, description: string, route: string) =>
    open({ kind: "confirm", title, description, action: t("remove"), danger: true, run: () => call(route, "DELETE", undefined, [customObjectsAtom]) });
  const title = `object-${object.name}`;
  return (
    <section aria-labelledby={title}>
      <div className="page__bar">
        <h2 id={title} className="section__title"><span>{object.namePlural}</span> <code className="muted" translate="no">{object.name}</code></h2>
        {canWrite
          ? (
            <>
              <Button size="sm" icon="plus" aria-label={z("newFieldOf", { name: object.name })} onClick={() => open({ kind: "customField", object })}>{z("newField")}</Button>
              <RowMenu
                name={object.name}
                items={[
                  { type: "item", id: "edit", label: t("edit"), icon: "pencil", onSelect: () => open({ kind: "customObject", object }) },
                  {
                    type: "item",
                    id: "delete",
                    label: t("remove"),
                    icon: "trash",
                    danger: true,
                    onSelect: () => remove(z("deleteObject", { name: object.name }), z("deleteObjectHint"), objectPath(object)),
                  },
                ]}
              />
            </>
          )
          : null}
      </div>
      {object.description ? <p className="muted wrap">{object.description}</p> : null}
      <Rows<CustomField>
        rows={object.fields.filter((f) => !f.isSystem)}
        caption={z("fieldsOf", { name: object.name })}
        rowKey={(f) => f.name}
        empty={{ icon: "table-cells", title: z("noFields") }}
        menu={canWrite
          ? (f) => [
            { type: "item", id: "edit", label: t("edit"), icon: "pencil", onSelect: () => open({ kind: "customField", object, field: f }) },
            {
              type: "item",
              id: "delete",
              label: t("remove"),
              icon: "trash",
              danger: true,
              onSelect: () => remove(z("deleteField", { name: f.name }), z("deleteFieldHint"), `${objectPath(object)}/fields/${encodeURIComponent(f.name)}`),
            },
          ]
          : undefined}
        columns={[
          {
            key: "name",
            header: z("field"),
            render: (f) => (
              <span className="stack">
                {f.label ? <span className="wrap">{f.label}</span> : null}
                <code className={f.label ? "muted" : undefined} translate="no">{f.name}</code>
              </span>
            ),
          },
          {
            key: "type",
            header: t("type"),
            render: (f) => (
              <span className="stack">
                <span>{[f.type, f.targetClass ?? f.currency ?? (f.maxRating ? `1–${f.maxRating}` : "")].filter(Boolean).join(" ")}</span>
                {f.options?.length ? <span className="muted wrap">{f.options.map((o) => o.label).join(", ")}</span> : null}
                {f.required ? <Badge>{z("fieldRequired")}</Badge> : null}
              </span>
            ),
          },
        ]}
      />
    </section>
  );
}
