/** A question before doing something, in a window of its own. */
import { type FormEvent, type ReactNode, useId } from "react";
import { Alert, Button, Modal } from "@zuccadev-labs/zuix/zui";
import { useTask } from "../ui/use-task";
import { bookTexts } from "./texts";

export function Ask({ title, hint, action, danger, size = "sm", run, onClose, children }: {
  title: string;
  hint: ReactNode;
  action: string;
  danger?: boolean;
  size?: "sm" | "md" | "lg";
  run: () => Promise<unknown>;
  onClose: () => void;
  children?: ReactNode;
}) {
  const t = bookTexts.useText();
  const id = useId();
  const task = useTask(run);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // In React it also reaches the form this window was opened from, which would send itself.
    e.stopPropagation();
    const form = e.currentTarget as HTMLFormElement;
    await task.start();
    form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  };
  return (
    <Modal
      open
      onOpenChange={(open) => open || task.busy || onClose()}
      size={size}
      title={title}
      description={hint}
      footer={
        <div className="dash-row">
          <Button type="submit" form={id} variant={danger ? "danger" : "primary"} loading={task.busy}>{action}</Button>
          <Button variant="ghost" disabled={task.busy} onClick={onClose}>{t("goBack")}</Button>
        </div>
      }
    >
      <form id={id} className="dash-form" onSubmit={submit} noValidate>
        {task.error ? <Alert tone="danger" role="alert">{task.error}</Alert> : null}
        {children}
      </form>
    </Modal>
  );
}
