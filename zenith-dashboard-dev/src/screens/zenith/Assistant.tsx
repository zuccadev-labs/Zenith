import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Alert, Badge, Button, CodeBlock, EmptyState, Field, Select, Textarea, ToolCall } from "@zuccadev-labs/zuix/zui";
import { AGENT_LIMITS } from "@core/api/agent";
import { coreTexts, describeError } from "@core/i18n/core";
import {
  agentAtom,
  askAtom,
  decideAtom,
  type Entry,
  forgetTalkAtom,
  providersAtom,
  schemasAtom,
  stopAskingAtom,
  talkAtom,
  TalkTooLong,
  thinkingAtom,
} from "../../state";
import { tools } from "../../i18n/tools";
import { zen } from "../../i18n/zenith";
import { Loaded, Page } from "../../ui/Page";

/** Questions to the model provider configured in Zenith. With `apps[].agent`, it reads rows and proposes changes. */
export default function Assistant() {
  const z = zen.useText();
  const [providers, reload] = useAtom(providersAtom);
  const forget = useSetAtom(forgetTalkAtom);
  const talk = useAtomValue(talkAtom);
  const agent = useAtomValue(agentAtom);
  const { busy } = useAtomValue(thinkingAtom);
  return (
    <Page
      title={z("section_assistant")}
      actions={talk.length ? <Button disabled={busy} onClick={() => forget()}>{z("startOver")}</Button> : null}
    >
      {agent
        ? <Alert tone="warning" className="page__intro">{z(agent.readRows ? "agentHint" : "agentCountsHint")}</Alert>
        : <p className="muted page__intro">{z("assistantHint")}</p>}
      <Loaded of={providers} reload={reload}>{(list) => <Talk providers={list.map((p) => p.name)} />}</Loaded>
    </Page>
  );
}

function Talk({ providers }: { providers: string[] }) {
  const z = zen.useText();
  const t = tools.useText();
  const c = coreTexts.useText();
  const talk = useAtomValue(talkAtom);
  const ask = useSetAtom(askAtom);
  const stop = useSetAtom(stopAskingAtom);
  const thinking = useAtomValue(thinkingAtom);
  const agent = useAtomValue(agentAtom);
  // Until the classes arrive there is nothing to tell the model about the app.
  const schemas = useAtomValue(schemasAtom);
  const waiting = schemas.status === "loading" && !schemas.data;
  const [text, setText] = useState("");
  const [provider, setProvider] = useState(providers[0]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || waiting || thinking.busy) return;
    void ask(text.trim(), provider);
    setText("");
  };
  if (!providers.length) return <EmptyState icon="chat-bubble-left-right" headingLevel={2} title={t("absent")} description={t("absentHint")} />;
  const error = thinking.here ? thinking.error : undefined;
  return (
    <div className="talk">
      {talk.length
        ? <ol className="plain" aria-live="polite">{talk.map((entry, i) => <li key={i} className="talk__turn"><Said entry={entry} /></li>)}</ol>
        : <EmptyState icon="chat-bubble-left-right" headingLevel={2} title={z(agent ? "agentEmpty" : "assistantEmpty")} />}
      <form className="work__form" onSubmit={submit}>
        {error ? <Alert tone="danger" role="alert">{error instanceof TalkTooLong ? z("talkTooLong") : describeError(error, c)}</Alert> : null}
        <Field label={z("question")}><Textarea rows={3} autoRows value={text} onChange={(e) => setText(e.target.value)} /></Field>
        <div className="page__bar">
          {providers.length > 1
            ? <Field label={z("model")}><Select value={provider!} onValueChange={setProvider} options={providers.map((p) => ({ value: p, label: p }))} /></Field>
            : null}
          <Button type="submit" variant="primary" icon="paper-airplane" loading={thinking.busy} disabled={!text.trim() || waiting}>{z("ask")}</Button>
          {thinking.busy ? <Button onClick={() => stop()}>{t("stop")}</Button> : null}
        </div>
      </form>
    </div>
  );
}

function Said({ entry }: { entry: Entry }) {
  const z = zen.useText();
  switch (entry.kind) {
    case "said":
      return (
        <>
          <strong>{entry.role === "user" ? z("you") : z("section_assistant")}</strong>
          <p className="talk__text">{entry.content}</p>
        </>
      );
    case "read":
      return <ToolCall name={entry.name} status={entry.error ? "error" : "success"} input={entry.input} output={entry.output} error={entry.error} />;
    case "write":
      return <Change entry={entry} />;
    case "limit":
      return <p className="muted">{z("callsLimit", { count: AGENT_LIMITS.calls })}</p>;
  }
}

/** A change the model proposes, whole, and the only place where it is accepted. */
function Change({ entry }: { entry: Extract<Entry, { kind: "write" }> }) {
  const z = zen.useText();
  const t = tools.useText();
  const decide = useSetAtom(decideAtom);
  const { id, state, proposal: { kind, className, count, request, detail } } = entry;
  const card = useRef<HTMLElement>(null);
  const waiting = state === "waiting";
  // On the card and not on a button: a key pressed while it appeared must not accept it.
  useEffect(() => {
    if (waiting) card.current?.focus();
  }, [waiting]);
  const what = z(`change_${kind}`, { count, name: className });
  return (
    <section ref={card} className="change" tabIndex={-1} aria-label={what}>
      <header className="change__head">
        <h2>{what}</h2>
        {waiting ? null : <Badge tone={state === "done" ? "success" : state === "failed" ? "danger" : "neutral"}>{z(`change_is_${state}`)}</Badge>}
      </header>
      <CodeBlock title={request} label={what} copyLabel={t("copy")} copiedLabel={t("copied")} code={JSON.stringify(detail, null, 2)} wrap maxHeight="18rem" />
      {state === "failed" ? <p className="bad">{typeof entry.answer === "string" ? entry.answer : JSON.stringify(entry.answer)}</p> : null}
      {waiting
        ? (
          <div className="page__bar">
            <Button onClick={() => decide(id, false)}>{z("decline")}</Button>
            <Button variant={kind === "delete" ? "danger" : "primary"} onClick={() => decide(id, true)}>{what}</Button>
          </div>
        )
        : null}
    </section>
  );
}
