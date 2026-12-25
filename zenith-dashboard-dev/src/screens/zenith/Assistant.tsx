import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Alert, Button, EmptyState, Field, Select, Textarea } from "@zuccadev-labs/zuix/zui";
import { useAction } from "@core/ui/use-action";
import { askAtom, forgetTalkAtom, providersAtom, schemasAtom, talkAtom } from "../../state";
import { tools } from "../../i18n/tools";
import { zen } from "../../i18n/zenith";
import { Loaded, Page } from "../../ui/Page";

/** Questions to the model provider configured in Zenith. It is told the classes, never their rows. */
export default function Assistant() {
  const z = zen.useText();
  const [providers, reload] = useAtom(providersAtom);
  const forget = useSetAtom(forgetTalkAtom);
  const talk = useAtomValue(talkAtom);
  return (
    <Page title={z("section_assistant")} actions={talk.length ? <Button onClick={() => forget()}>{z("startOver")}</Button> : null}>
      <p className="muted page__intro">{z("assistantHint")}</p>
      <Loaded of={providers} reload={reload}>{(list) => <Talk providers={list.map((p) => p.name)} />}</Loaded>
    </Page>
  );
}

function Talk({ providers }: { providers: string[] }) {
  const z = zen.useText();
  const t = tools.useText();
  const talk = useAtomValue(talkAtom);
  const ask = useSetAtom(askAtom);
  // Until the classes arrive there is nothing to tell the model about the app.
  const schemas = useAtomValue(schemasAtom);
  const waiting = schemas.status === "loading" && !schemas.data;
  const [text, setText] = useState("");
  const [provider, setProvider] = useState(providers[0]);
  const stop = useRef<AbortController>(null);
  useEffect(() => () => stop.current?.abort(), []);
  const send = useAction(async () => {
    stop.current = new AbortController();
    const { signal } = stop.current;
    try {
      await ask(text.trim(), provider, signal);
      setText("");
    } catch (e) {
      if (!signal.aborted) throw e;
    }
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim() && !waiting) void send.start();
  };
  if (!providers.length) return <EmptyState icon="chat-bubble-left-right" headingLevel={2} title={t("absent")} description={t("absentHint")} />;
  return (
    <div className="talk">
      {talk.length
        ? (
          <ol className="plain" aria-live="polite">
            {talk.map((turn, i) => (
              <li key={i} className="talk__turn">
                <strong>{turn.role === "user" ? z("you") : z("section_assistant")}</strong>
                <p className="talk__text">{turn.content}</p>
              </li>
            ))}
          </ol>
        )
        : <EmptyState icon="chat-bubble-left-right" headingLevel={2} title={z("assistantEmpty")} />}
      <form className="work__form" onSubmit={submit}>
        {send.error ? <Alert tone="danger" role="alert">{send.error}</Alert> : null}
        <Field label={z("question")}><Textarea rows={3} autoRows value={text} onChange={(e) => setText(e.target.value)} /></Field>
        <div className="page__bar">
          {providers.length > 1
            ? <Field label={z("model")}><Select value={provider!} onValueChange={setProvider} options={providers.map((p) => ({ value: p, label: p }))} /></Field>
            : null}
          <Button type="submit" variant="primary" icon="paper-airplane" loading={send.busy} disabled={!text.trim() || waiting}>{z("ask")}</Button>
          {send.busy ? <Button onClick={() => stop.current?.abort()}>{t("stop")}</Button> : null}
        </div>
      </form>
    </div>
  );
}
