import { useSetAtom } from "jotai";
import { type FormEvent, type MouseEvent, type ReactNode, useEffect, useId, useState } from "react";
import { Alert, Button, ConfirmDialog, Modal } from "@zuccadev-labs/zuix/zui";
import { texts } from "../../../i18n";
import { dialogAtom } from "../../../state";

/** What changes a value without an `input` event: zuix's lists, boxes and switches. */
const CHOICES = "[role=option], [role=checkbox], [role=switch], [role=radio], [role=menuitemradio], [role=menuitemcheckbox]";

/** A dialog with one form: its error on top, what it does written on the button, and a warning before losing changes. */
export function FormModal({ title, description, size, action, danger, busy, error, disabled, onSubmit, extra, children }: {
  title: ReactNode;
  description?: ReactNode;
  size?: "sm" | "md" | "lg";
  action: string;
  danger?: boolean;
  busy?: boolean;
  error?: string;
  disabled?: boolean;
  onSubmit: () => void;
  /** Another action, before the usual two. */
  extra?: ReactNode;
  children?: ReactNode;
}) {
  const t = texts.useText();
  const id = useId();
  const setDialog = useSetAtom(dialogAtom);
  const [touched, setTouched] = useState(false);
  const [leaving, setLeaving] = useState(false);
  // What is typed to confirm a deletion is no work to lose.
  const close = () => (touched && !danger ? setLeaving(true) : setDialog(null));
  useEffect(() => {
    if (!touched) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", stay);
    return () => removeEventListener("beforeunload", stay);
  }, [touched]);
  useEffect(() => {
    if (error) setTouched(true);
  }, [error]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (disabled) return;
    // From here it is saved, or its error says it is not.
    setTouched(false);
    onSubmit();
  };
  const choose = (e: MouseEvent) => {
    if ((e.target as Element).closest(CHOICES)) setTouched(true);
  };
  return (
    <>
      <Modal
        open
        size={size}
        fullScreen={size === "lg" ? "compact" : "none"}
        dismissible={!busy}
        onOpenChange={(open) => !open && close()}
        title={title}
        description={description}
        footer={
          <>
            {extra}
            <Button onClick={close}>{t("cancel")}</Button>
            <Button type="submit" form={id} variant={danger ? "danger" : "primary"} loading={busy} disabled={disabled}>
              {action}
            </Button>
          </>
        }
      >
        {/* The events of a list open over the dialog come up here too. */}
        <form id={id} className="dash-form" onSubmit={submit} onInput={() => setTouched(true)} onClickCapture={choose}>
          {error ? <Alert tone="danger" role="alert">{error}</Alert> : null}
          {children}
        </form>
      </Modal>
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        title={t("discardTitle")}
        description={t("discardHint")}
        confirmLabel={t("discard")}
        cancelLabel={t("keepEditing")}
        intent="danger"
        onConfirm={() => setDialog(null)}
      />
    </>
  );
}
