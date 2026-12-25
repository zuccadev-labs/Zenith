import { useSetAtom } from "jotai";
import { type FormEvent, type ReactNode, useId } from "react";
import { Alert, Button, Modal } from "@zuccadev-labs/zuix/zui";
import { texts } from "../../../i18n";
import { dialogAtom } from "../../../state";

/** A dialog with one form: its error on top, and what it does written on the button. */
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
  const close = useSetAtom(dialogAtom);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!disabled) onSubmit();
  };
  return (
    <Modal
      open
      size={size}
      fullScreen={size === "lg" ? "compact" : "none"}
      dismissible={!busy}
      onOpenChange={(open) => !open && close(null)}
      title={title}
      description={description}
      footer={
        <>
          {extra}
          <Button onClick={() => close(null)}>{t("cancel")}</Button>
          <Button type="submit" form={id} variant={danger ? "danger" : "primary"} loading={busy} disabled={disabled}>
            {action}
          </Button>
        </>
      }
    >
      <form id={id} className="dash-form" onSubmit={submit}>
        {error ? <Alert tone="danger" role="alert">{error}</Alert> : null}
        {children}
      </form>
    </Modal>
  );
}
