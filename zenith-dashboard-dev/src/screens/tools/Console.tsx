import { useAtomValue } from "jotai";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Button, CodeBlock, Field, Input, Select, Textarea } from "@zuccadev-labs/zuix/zui";
import { ApiError } from "@core/api/client";
import { coreTexts, describeError } from "@core/i18n/core";
import type { FromSandbox, ToSandbox } from "../../../console/protocol";
import { browsingAsAtom, canWriteAtom, zenithAtom } from "../../state";
import { tools } from "../../i18n/tools";
import { useSlug } from "../../ui/navigation";
import { sandboxUrl } from "../../ui/sandbox";
import { Page } from "../../ui/Page";
import { readObject, splitPath } from "./format";

type Tab = "rest" | "graphql" | "js";
interface Answer {
  ok: boolean;
  text: string;
  ms: number;
}

export default function Console() {
  const t = tools.useText();
  const slug = useSlug();
  const navigate = useNavigate();
  const { tab = "rest" } = useParams();
  const canWrite = useAtomValue(canWriteAtom);
  const as = useAtomValue(browsingAsAtom);
  // GraphQL goes by POST, which a read-only operator does not have.
  const tabs: Tab[] = canWrite ? ["rest", "graphql", "js"] : ["rest", "js"];
  return (
    <Page
      title={t("section_console")}
      tabs={tabs.map((value) => ({ value, label: t(value) }))}
      tab={tab as Tab}
      onTab={(next) => navigate(`/apps/${encodeURIComponent(slug)}/console/${next}`)}
    >
      {as ? <p className="muted page__intro">{t("asUserNote", { name: as.username })}</p> : null}
      {tab === "js" ? <JavaScript /> : tab === "graphql" && canWrite ? <GraphQL /> : <Rest />}
    </Page>
  );
}

/** One request at a time, and what came back with its time. */
function useAnswer() {
  const c = coreTexts.useText();
  const [answer, setAnswer] = useState<Answer>();
  const [abort, setAbort] = useState<AbortController>();
  const run = async (ask: (signal: AbortSignal) => Promise<unknown>) => {
    const control = new AbortController();
    setAbort(control);
    const start = performance.now();
    const took = () => Math.round(performance.now() - start);
    try {
      const data = await ask(control.signal);
      setAnswer({ ok: true, text: JSON.stringify(data, null, 2), ms: took() });
    } catch (e) {
      if (control.signal.aborted) return;
      const code = e instanceof ApiError && e.code !== undefined ? ` (${e.code})` : "";
      const status = e instanceof ApiError && e.status ? `HTTP ${e.status}${code}: ` : "";
      setAnswer({ ok: false, text: status + describeError(e, c), ms: took() });
    } finally {
      setAbort(undefined);
    }
  };
  return { answer, run, stop: abort && (() => abort.abort()) };
}

function Work({ onSubmit, stop, disabled, action, children, output }: {
  onSubmit: () => void;
  stop?: () => void;
  disabled?: boolean;
  action: string;
  children: ReactNode;
  output: ReactNode;
}) {
  const t = tools.useText();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!disabled && !stop) onSubmit();
  };
  return (
    <div className="work">
      <form
        className="work__form"
        onSubmit={submit}
        onKeyDown={(e) => (e.ctrlKey || e.metaKey) && e.key === "Enter" && e.currentTarget.requestSubmit()}
      >
        {children}
        <div className="dash-row">
          <Button type="submit" variant="primary" icon="play" disabled={disabled || !!stop}>{action}</Button>
          {stop ? <Button icon="x-mark" onClick={stop}>{t("stop")}</Button> : null}
        </div>
      </form>
      <div className="work__out" role="status" aria-live="polite">{output}</div>
    </div>
  );
}

function Out({ answer }: { answer?: Answer }) {
  const t = tools.useText();
  if (!answer) return null;
  return answer.ok
    ? <CodeBlock code={answer.text} title={`${t("result")}, ${t("tookMs", { ms: answer.ms })}`} label={t("result")} copyLabel={t("copy")} copiedLabel={t("copied")} wrap />
    : <p className="bad">{answer.text}</p>;
}

function Rest() {
  const t = tools.useText();
  const zenith = useAtomValue(zenithAtom)!;
  const canWrite = useAtomValue(canWriteAtom);
  const [method, setMethod] = useState("GET");
  const [path, setPath] = useState("/serverInfo");
  const [body, setBody] = useState("");
  const { answer, run, stop } = useAnswer();
  const target = splitPath(path);
  const json = readObject(body);
  const hasBody = method === "POST" || method === "PUT";
  return (
    <Work
      action={t("send")}
      stop={stop}
      disabled={!target || (hasBody && !json)}
      onSubmit={() =>
        void run((signal) =>
          zenith.call(target!.route, { method, query: target!.query, body: hasBody ? json : undefined, signal })
        )}
      output={<Out answer={answer} />}
    >
      <div className="work__line">
        <Field label={t("method")}>
          <Select
            value={method}
            options={(canWrite ? ["GET", "POST", "PUT", "DELETE"] : ["GET"]).map((value) => ({ value, label: value }))}
            onValueChange={setMethod}
          />
        </Field>
        <Field label={t("path")}>
          <Input mono spellCheck={false} autoCapitalize="none" value={path} onChange={(e) => setPath(e.target.value)} />
        </Field>
      </div>
      {hasBody
        ? (
          <Field label={t("body")} hint={t("optional")} error={json ? undefined : t("jsonInvalid")}>
            <Textarea mono spellCheck={false} rows={6} autoRows maxRows={24} placeholder="{}" value={body} onChange={(e) => setBody(e.target.value)} />
          </Field>
        )
        : null}
    </Work>
  );
}

function GraphQL() {
  const t = tools.useText();
  const zenith = useAtomValue(zenithAtom)!;
  const [query, setQuery] = useState("{\n  __schema {\n    queryType {\n      fields {\n        name\n      }\n    }\n  }\n}");
  const [variables, setVariables] = useState("");
  const { answer, run, stop } = useAnswer();
  const values = readObject(variables);
  return (
    <Work
      action={t("run")}
      stop={stop}
      disabled={!query.trim() || !values}
      onSubmit={() => void run((signal) => zenith.call("/graphql", { method: "POST", body: { query, variables: values }, signal }))}
      output={<Out answer={answer} />}
    >
      <Field label={t("query")}>
        <Textarea mono spellCheck={false} rows={10} autoRows maxRows={28} value={query} onChange={(e) => setQuery(e.target.value)} />
      </Field>
      <Field label={t("variables")} hint={t("optional")} error={values ? undefined : t("jsonInvalid")}>
        <Textarea mono spellCheck={false} rows={2} autoRows maxRows={12} placeholder="{}" value={variables} onChange={(e) => setVariables(e.target.value)} />
      </Field>
    </Work>
  );
}

interface Line {
  level: "debug" | "info" | "warn" | "error" | "result";
  text: string;
}

/**
 * JavaScript runs in a frame with an origin of its own and no network. What it asks of Zenith goes through here, with
 * the same limits as the rest of the dashboard; the frame never sees a session or a token.
 */
function JavaScript() {
  const t = tools.useText();
  const zenith = useAtomValue(zenithAtom)!;
  const frame = useRef<HTMLIFrameElement>(null);
  const [turn, setTurn] = useState(0);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [code, setCode] = useState(() => t("jsExample"));
  const latest = useRef(zenith);
  latest.current = zenith;

  useEffect(() => {
    const tell = (message: ToSandbox) => frame.current?.contentWindow?.postMessage(message, "*");
    const add = (line: Line) => setLines((now) => [...now.slice(-499), line]);
    const hear = async (event: MessageEvent<FromSandbox>) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const m = event.data;
      if (m.type === "ready") setReady(true);
      else if (m.type === "log") add({ level: m.level, text: String(m.text) });
      else if (m.type === "done") {
        setBusy(false);
        if (m.text !== undefined) add({ level: m.ok ? "result" : "error", text: String(m.text) });
      } else if (m.type === "request") {
        const target = splitPath(String(m.path));
        const method = String(m.method).toUpperCase();
        const body = m.body && typeof m.body === "object" ? m.body as Record<string, unknown> : undefined;
        try {
          if (!target) throw new ApiError("That is not a path of this app.", 400);
          const read = method === "GET" || method === "DELETE";
          const query = { ...target.query };
          if (read) {
            for (const [k, v] of Object.entries(body ?? {})) {
              if (v !== undefined) query[k] = typeof v === "string" ? v : JSON.stringify(v);
            }
          }
          tell({ type: "answer", id: m.id, status: 200, body: await latest.current.call(target.route, { method, query, body: read ? undefined : body ?? {} }) });
        } catch (e) {
          const error = e instanceof ApiError ? e : new ApiError(String(e), 500);
          tell({ type: "answer", id: m.id, status: error.status || 503, body: { code: error.code ?? 1, error: error.message } });
        }
      }
    };
    addEventListener("message", hear);
    return () => removeEventListener("message", hear);
  }, []);

  const stop = () => {
    // A script cannot be interrupted, but its page can go away.
    setReady(false);
    setBusy(false);
    setTurn((n) => n + 1);
  };
  return (
    <>
      <iframe
        key={turn}
        ref={frame}
        className="sr-only"
        title={t("js")}
        tabIndex={-1}
        aria-hidden
        sandbox="allow-scripts"
        src={sandboxUrl()}
      />
      <Work
        action={t("run")}
        disabled={!ready || !code.trim()}
        stop={busy ? stop : undefined}
        onSubmit={() => {
          setBusy(true);
          setLines((now) => [...now, { level: "debug", text: `> ${code.trim()}` }]);
          frame.current?.contentWindow?.postMessage({ type: "run", code } satisfies ToSandbox, "*");
        }}
        output={lines.length
          ? (
            <>
              <div className="dash-row"><Button size="sm" variant="ghost" onClick={() => setLines([])}>{t("clear")}</Button></div>
              <ol className="lines">
                {lines.map((l, i) => <li key={i} data-level={l.level}><pre translate="no">{l.text}</pre></li>)}
              </ol>
            </>
          )
          : ready
          ? null
          : <p className="muted">{t("jsLoading")}</p>}
      >
        <Field label={t("code")} hint={t("jsHint")}>
          <Textarea mono spellCheck={false} rows={8} autoRows maxRows={28} value={code} onChange={(e) => setCode(e.target.value)} />
        </Field>
      </Work>
    </>
  );
}
