import { atom } from "jotai";
import { slugAtom } from "./location";
import { classGroupsAtom, schemasAtom } from "./schemas";
import { list, operatorAtom, results } from "./tools";
import { hasPieceAtom } from "./zenith";
import { resourceAtom } from "@core/state/resource";

export interface Provider {
  name: string;
  kind?: string;
  model?: string;
}
const listed = list("/ai/providers", (d) => results<Provider>(d));
/** The model providers of the engine. Without its AI piece there is nothing to ask. */
export const providersAtom = resourceAtom(async (get) => {
  if (!get(hasPieceAtom)("ai")) return [];
  const r = get(listed);
  return r.data ?? [];
}, (get) => get(slugAtom) ?? "");

export interface Turn {
  role: "user" | "assistant";
  content: string;
}
const talks = atom<Readonly<Record<string, readonly Turn[]>>>({});
/** The conversation with this app's assistant. It lives as long as the page. */
export const talkAtom = atom((get) => get(talks)[get(slugAtom) ?? ""] ?? []);
export const forgetTalkAtom = atom(null, (get, set) => set(talks, { ...get(talks), [get(slugAtom) ?? ""]: [] }));

/** What the model is told: the names and types of the app's classes. Never a row, never a setting. */
export const briefAtom = atom((get) => {
  const { own } = get(classGroupsAtom);
  const schemas = get(schemasAtom).data?.schemas ?? [];
  const lines = schemas.filter((s) => own.includes(s.className) || s.className === "_User").map((s) => {
    const fields = Object.entries(s.fields).map(([n, f]) => `${n}: ${f.type}${f.targetClass ? `<${f.targetClass}>` : ""}`);
    return `${s.className}(${fields.join(", ")})`;
  });
  return [
    "You help a developer with an app that runs on Zenith, a backend compatible with Parse Server.",
    "You cannot read or change its data: you explain, and you write queries, Cloud Code and aggregation pipelines for the developer to run.",
    "Answer in the language of the question, briefly, in plain text. Its classes are:",
    ...lines,
  ].join("\n");
});

export const askAtom = atom(null, async (get, set, question: string, provider: string | undefined, signal: AbortSignal) => {
  const slug = get(slugAtom) ?? "";
  const before = get(talkAtom);
  const asked: Turn[] = [...before, { role: "user", content: question }];
  const { text } = await get(operatorAtom)!.call<{ text?: string }>("/ai/chat", {
    method: "POST",
    signal,
    body: { ...(provider ? { provider } : {}), messages: [{ role: "system", content: get(briefAtom) }, ...asked] },
  });
  set(talks, (all) => ({ ...all, [slug]: [...asked, { role: "assistant", content: text ?? "" }] }));
});
