import { useAtom, useAtomValue } from "jotai";
import { useMemo, useState } from "react";
import { Badge, EmptyState, Input, Switch } from "@zuccadev-labs/zuix/zui";
import { canWriteAtom, type Piece, piecesAtom, serverInfoAtom } from "../../state";
import { zen } from "../../i18n/zenith";
import { Loaded, Page, Refresh } from "../../ui/Page";
import { useCall, useOpen, useOperate } from "./parts";

export default function Pieces() {
  const z = zen.useText();
  const [pieces, reload] = useAtom(piecesAtom);
  const [find, setFind] = useState("");
  return (
    <Page title={z("section_pieces")} actions={<Refresh onClick={reload} />}>
      <p className="muted page__intro">{z("piecesHint")}</p>
      <Input
        className="page__find"
        type="search"
        icon="magnifying-glass"
        aria-label={z("findPiece")}
        placeholder={z("findPiece")}
        value={find}
        onChange={(e) => setFind(e.target.value)}
      />
      <Loaded of={pieces} reload={reload}>{(list) => <Groups list={list} find={find} />}</Loaded>
    </Page>
  );
}

function Groups({ list, find }: { list: Piece[]; find: string }) {
  const z = zen.useText();
  const groups = useMemo(() => {
    const text = find.trim().toLowerCase();
    const out = new Map<string, Piece[]>();
    for (const p of list) {
      if (text && !`${p.id} ${p.summary} ${p.group}`.toLowerCase().includes(text)) continue;
      out.set(p.group, [...(out.get(p.group) ?? []), p]);
    }
    return [...out];
  }, [list, find]);
  if (!groups.length) return <EmptyState icon="puzzle-piece" headingLevel={2} title={z("noPieces")} />;
  return groups.map(([group, pieces]) => (
    <section key={group}>
      <h2 className="section__title" translate="no">{group}</h2>
      <ul className="plain pieces">
        {pieces.map((p) => (
          <li key={p.id}>
            <span className="stack">
              <code translate="no">{p.id}</code>
              <span className="muted">{p.summary}</span>
            </span>
            {p.required ? <Badge>{z("required")}</Badge> : <Toggle piece={p} />}
          </li>
        ))}
      </ul>
    </section>
  ));
}

function Toggle({ piece: { id, enabled } }: { piece: Piece }) {
  const z = zen.useText();
  const canWrite = useAtomValue(canWriteAtom);
  const operate = useOperate();
  const call = useCall();
  const open = useOpen();
  const route = `/zen/features/${encodeURIComponent(id)}`;
  // What the rest of the menu shows depends on the pieces that are on.
  const reload = [piecesAtom, serverInfoAtom];
  return (
    <Switch
      checked={enabled}
      disabled={!canWrite}
      aria-label={id}
      onCheckedChange={(on) =>
        on
          ? void operate(route, "PUT", { body: { enabled: true }, done: z("turnedOn", { name: id }), reload })
          : open({
            kind: "confirm",
            title: z("turnOff", { name: id }),
            description: z("turnOffHint"),
            action: z("turnOff", { name: id }),
            danger: true,
            run: () => call(route, "PUT", { enabled: false }, reload),
          })}
    />
  );
}
