import { useAtom, useAtomValue } from "jotai";
import { Button, DataTable } from "@zuccadev-labs/zuix/zui";
import { filterFromCell } from "@core/parse/filters";
import type { Field } from "@core/parse/types";
import { toText } from "@core/parse/values";
import { texts } from "../../i18n";
import { schemaAtom, uniqueValuesAtom, viewAtom } from "../../state";
import { useSetView } from "../../ui/navigation";
import { Loaded } from "../../ui/Page";

/** The different values of a field among the rows that match: what the `unique` filter lists. */
export function UniqueValues({ field: name }: { field: string }) {
  const t = texts.useText();
  const field = useAtomValue(schemaAtom)!.fields[name] as Field | undefined;
  const { filters } = useAtomValue(viewAtom);
  const [values, reload] = useAtom(uniqueValuesAtom);
  const setView = useSetView();
  return (
    <div className="browser__grid">
      <Loaded of={values} reload={reload}>
        {(list) => (
          <DataTable
            caption={t("uniqueOf", { field: name, count: list.length })}
            rows={list.map((value, id) => ({ id, value }))}
            rowKey={(r) => r.id}
            density="compact"
            framed={false}
            stickyHeader
            virtualize={list.length > 60}
            columns={[{
              key: "value",
              header: name,
              sortable: true,
              accessor: (r) => (typeof r.value === "number" ? r.value : toText(r.value)),
              render: ({ value }) => {
                const same = field && filterFromCell(name, field, { objectId: "", [name]: value });
                const text = toText(value) || t("noValue");
                return same
                  ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      title={t("seeTheirRows")}
                      onClick={() => setView({ filters: [...filters.filter((f) => f.constraint !== "unique"), same] })}
                    >
                      {text}
                    </Button>
                  )
                  : <span className="wrap">{text}</span>;
              },
            }]}
          />
        )}
      </Loaded>
    </div>
  );
}
