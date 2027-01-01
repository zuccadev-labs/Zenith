/** The opportunities by stage: each column with what it adds up to, and a card that moves to the next stage. */
import { atom, useAtomValue, useSetAtom } from "jotai";
import { useEffect, useState } from "react";
import { KanbanBoard, type KanbanColumn, useToast } from "@zuccadev-labs/zuix/zui";
import { resourceAtom } from "@core/state/resource";
import { dateOf, useFormat, type When } from "../format";
import { ownerOf, zenithAtom } from "../state";
import { Loaded } from "../ui/Loaded";
import { useLinks } from "../ui/links";
import { useQuickTask } from "../ui/use-task";
import { BOOKS, DEAL_STAGES, routeOf } from "./definitions";
import { useMoney } from "./show";
import { askerOf, LINKED, nameOf, type Page, viewOf, whereOf } from "./state";
import { bookTexts, valueLabel } from "./texts";

export const boardViewAtom = atom<"board" | "list">("board");
const PER_STAGE = 50;
const book = BOOKS.deals;

interface Column {
  stage: string;
  page: Page;
  totals: { currency: string; amount: number }[];
}
interface Summary {
  stages: { stage: string; count: number; totals: { currency: string; amount: number }[] }[];
}

const boardAtom = resourceAtom<Column[]>((get, signal) => {
  const ask = get(askerOf);
  if (!ask) return undefined;
  const { q, filters: { stage: _all, ...filters } } = get(viewOf("deals"));
  let cut = false;
  return (async () => {
    const [where, summary] = await Promise.all([
      whereOf(book, { q, filters }, { ...ask, signal, onCut: () => (cut = true) }),
      ask.zenith.call<Summary>("/admin/crm/pipeline/summary", { signal }),
    ]);
    // The stages everyone has, and the ones this business made up.
    const stages = [...DEAL_STAGES, ...summary.stages.map((s) => s.stage).filter((s) => !DEAL_STAGES.includes(s))];
    const narrowed = Object.keys(where).length > 0;
    return await Promise.all(stages.map(async (stage) => ({
      stage,
      page: {
        ...await ask.zenith.call<Page>(routeOf(book), {
          query: { where: JSON.stringify({ $and: [where, { stage }] }), order: "-updatedAt", limit: PER_STAGE, count: 1 },
          signal,
        }),
        cut,
      },
      // What a whole stage adds up to says nothing of a search.
      totals: narrowed ? [] : summary.stages.find((s) => s.stage === stage)?.totals ?? [],
    })));
  })();
}, ownerOf);

function Columns({ columns }: { columns: Column[] }) {
  const t = bookTexts.useText();
  const f = useFormat();
  const money = useMoney();
  const links = useLinks();
  const { toast } = useToast();
  const zenith = useAtomValue(zenithAtom)!;
  const reload = useSetAtom(boardAtom);
  const drawn = (): KanbanColumn[] =>
    columns.map(({ stage, page, totals }) => ({
      id: stage,
      title: [valueLabel(t, stage), ...totals.filter((x) => x.amount).map((x) => money(x.amount, x.currency))].join("  "),
      tone: stage === "won" ? "success" : stage === "lost" ? "danger" : "neutral",
      cards: page.results.map((d) => ({
        id: d.objectId,
        title: String(d.title),
        description: [nameOf(d.account, page.names) || nameOf(d.contact, page.names), d.amount ? money(d.amount, d.currency) : ""]
          .filter(Boolean).join("\n") || undefined,
        ...(dateOf(d.closeDate as When) ? { due: f.day(d.closeDate as When), dueISO: dateOf(d.closeDate as When)!.toISOString() } : {}),
        ...(nameOf(d.owner, page.names) ? { assignees: [{ name: nameOf(d.owner, page.names) }] } : {}),
      })),
    }));
  // A moved card stays where it was left while Zenith answers.
  const [moved, setMoved] = useState<KanbanColumn[] | null>(null);
  useEffect(() => setMoved(null), [columns]);
  const move = useQuickTask(async (id: string, stage: string, name: string) => {
    try {
      await zenith.call(routeOf(book, id), { method: "PUT", body: { stage } });
      toast({ title: t("moved", { name, stage: valueLabel(t, stage) }), intent: "success" });
    } catch (e) {
      setMoved(null);
      throw e;
    } finally {
      reload();
    }
  });
  const shown = moved ?? drawn();
  const cut = columns.filter((x) => x.page.count > x.page.results.length);
  return (
    <>
      {columns.some((x) => x.page.cut) ? <p className="quiet">{t("linkedCut", { n: LINKED })}</p> : null}
      <KanbanBoard
        label={t("board")}
        columns={shown}
        onOpen={({ cardId }) => links.go(`deals/${encodeURIComponent(cardId)}`)}
        onMove={(m) => {
          if (m.fromColumn === m.toColumn || move.busy) return setMoved(null);
          setMoved(m.columns);
          const card = shown.flatMap((x) => x.cards).find((x) => x.id === m.cardId);
          void move.start(m.cardId, m.toColumn, card?.title ?? "");
        }}
      />
      {cut.map((x) => (
        <p key={x.stage} className="quiet">
          {t("boardMore", { stage: valueLabel(t, x.stage), shown: x.page.results.length, total: x.page.count })}
        </p>
      ))}
    </>
  );
}

export function Board() {
  const board = useAtomValue(boardAtom);
  const reload = useSetAtom(boardAtom);
  return <Loaded of={board} reload={reload} rows={6}>{(columns) => <Columns columns={columns} />}</Loaded>;
}
