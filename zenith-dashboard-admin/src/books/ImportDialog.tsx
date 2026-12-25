/** Brings records from a CSV file: first what would happen, then how it went. */
import { useAtomValue } from "jotai";
import { useRef, useState } from "react";
import { Alert, Button, FileUpload, Modal, Progress } from "@zuccadev-labs/zuix/zui";
import { texts, useDescribe } from "../i18n";
import { useTask } from "../ui/use-task";
import { importable, MAX_IMPORT, type Plan, planImport, runImport } from "./csv";
import type { Book } from "./definitions";
import { askerOf } from "./state";
import { bookTexts, fieldLabel } from "./texts";

const SHOWN = 8;
const MAX_FILE = 5 * 1024 * 1024;

function Problems({ title, lines }: { title: string; lines: string[] }) {
  const t = bookTexts.useText();
  return (
    <Alert tone="warning" title={title}>
      <ul className="problems">
        {lines.slice(0, SHOWN).map((l) => <li key={l}>{l}</li>)}
      </ul>
      {lines.length > SHOWN ? <p className="quiet">{t("andMore", { n: lines.length - SHOWN })}</p> : null}
    </Alert>
  );
}

export function ImportDialog({ book, onClose, onDone }: { book: Book; onClose: () => void; onDone: () => void }) {
  const t = bookTexts.useText();
  const c = texts.useText();
  const describe = useDescribe();
  const ask = useAtomValue(askerOf)!;
  const [plan, setPlan] = useState<Plan | null>(null);
  const [done, setDone] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof runImport>> | null>(null);
  const stop = useRef<AbortController>(undefined);
  const read = useTask(async (file: File) => {
    setPlan(null);
    setPlan(planImport(book, await file.text(), t));
  });
  const run = useTask(async () => {
    stop.current = new AbortController();
    setDone(0);
    try {
      setResult(await runImport(book, plan!, ask, stop.current.signal, setDone, describe));
    } finally {
      onDone();
    }
  });
  const refused = plan && (plan.missing
    ? t("importNoColumn", { column: plan.missing })
    : plan.total === 0
    ? t("importEmpty")
    : plan.total > MAX_IMPORT
    ? t("importTooMany", { n: plan.total, max: MAX_IMPORT })
    : null);
  const ready = !!plan && !refused && plan.rows.length > 0 && !result && !run.error;
  return (
    <Modal
      open
      onOpenChange={(open) => open || run.busy || onClose()}
      title={t("importCsv")}
      footer={
        <div className="dash-row">
          {ready ? <Button variant="primary" loading={run.busy} onClick={() => void run.start()}>{t("importGo", { n: plan.rows.length })}</Button> : null}
          {run.busy
            ? <Button onClick={() => stop.current?.abort()}>{t("stop")}</Button>
            : <Button variant="ghost" onClick={onClose}>{result ? t("close") : c("cancel")}</Button>}
        </div>
      }
    >
      <div className="dash-form">
        {result
          ? (
            <>
              <Alert tone={result.done ? "success" : "warning"} role="status">{t("imported", { n: result.done })}</Alert>
              {result.failed.length
                ? <Problems title={t("someFailed", { n: result.failed.length })} lines={result.failed.map((x) => t("rowFailed", { ...x }))} />
                : null}
            </>
          )
          : run.busy
          ? <Progress value={done} max={plan!.rows.length} label={t("importing", { done, n: plan!.rows.length })} />
          : (
            <>
              <p className="quiet">
                {t("importHint", {
                  columns: importable(book).map((f) => `${fieldLabel(t, book.id, f.name)}${f.required ? "*" : ""}`).join(", "),
                })}
              </p>
              <FileUpload accept=".csv,text/csv" maxSize={MAX_FILE} label={t("pickFile")} onFiles={([file]) => file && void read.start(file)} />
              {run.error || read.error ? <Alert tone="danger" role="alert">{run.error ?? read.error}</Alert> : null}
              {refused ? <Alert tone="danger" role="alert">{refused}</Alert> : null}
              {plan && !refused
                ? (
                  <>
                    <p role="status">{t("importReady", { n: plan.rows.length })}</p>
                    {plan.ignored.length ? <p className="quiet">{t("importIgnored", { columns: plan.ignored.join(", ") })}</p> : null}
                    {plan.problems.length
                      ? (
                        <Problems
                          title={t("importBad", { n: plan.total - plan.rows.length })}
                          lines={plan.problems.map((p) => t("rowProblem", { ...p }))}
                        />
                      )
                      : null}
                  </>
                )
                : null}
            </>
          )}
      </div>
    </Modal>
  );
}
