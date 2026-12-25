import { useAtomValue } from "jotai";
import { NativeSelect, Pagination } from "@zuccadev-labs/zuix/zui";
import { localeAtom } from "@core/state/preferences";
import { texts } from "../../i18n";
import { countAtom, PAGE_SIZES, rowsAtom, viewAtom } from "../../state";
import { useSetView } from "../../ui/navigation";

/** Zenith does not skip more rows than this: past it, a filter or another order reaches the rest. */
const REACH = 100_000;

export function Footer() {
  const t = texts.useText();
  const locale = useAtomValue(localeAtom);
  const { page, size } = useAtomValue(viewAtom);
  const count = useAtomValue(countAtom).data;
  const shown = useAtomValue(rowsAtom).data?.length ?? 0;
  const setView = useSetView();
  const number = new Intl.NumberFormat(locale);
  const from = (page - 1) * size;
  const pages = Math.min(Math.ceil((count ?? 0) / size), Math.floor(REACH / size) + 1);
  return (
    <footer className="browser__foot">
      <span className="browser__range">
        {shown
          ? t("range", { from: number.format(from + 1), to: number.format(from + shown) })
          : null}
      </span>
      {pages > 1
        ? <Pagination size="sm" page={page} pageCount={pages} onPageChange={(next) => setView({ page: next })} />
        : null}
      <label className="dash-row">
        <span className="browser__per">{t("perPage")}</span>
        <NativeSelect
          size="sm"
          block={false}
          value={String(size)}
          options={PAGE_SIZES.map((n) => ({ value: String(n), label: String(n) }))}
          onChange={(e) => setView({ size: Number(e.target.value) })}
        />
      </label>
    </footer>
  );
}
