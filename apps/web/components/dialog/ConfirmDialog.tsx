"use client";

import { Dialog } from "./Dialog";

export interface ConfirmDialogProps {
  readonly open: boolean;
  readonly title: string;
  /** What happens if the user confirms, in plain words. */
  readonly message: string;
  readonly confirmLabel: string;
  readonly cancelLabel?: string;
  /** Shown while `onConfirm` runs; both buttons are disabled meanwhile. */
  readonly busyLabel?: string;
  readonly busy?: boolean;
  /** An error from the last attempt, announced to assistive technology. */
  readonly error?: string | null;
  /** Marks an action that cannot be undone, such as a permanent delete. */
  readonly destructive?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/**
 * Asks once before an action the user may regret. Built on the modal Dialog, so focus moves
 * inside, stays trapped, and Escape cancels. The cancel button comes first, so it gets focus.
 */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel = "Cancel",
  busyLabel,
  busy = false,
  error = null,
  destructive = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={busy ? () => undefined : onCancel}
      title={title}
      className="confirm-dialog"
    >
      <p>{message}</p>
      {error === null ? null : <p role="alert">{error}</p>}
      <div className="confirm-dialog-actions">
        <button type="button" onClick={onCancel} disabled={busy}>
          {cancelLabel}
        </button>
        <button
          type="button"
          className={destructive ? "confirm-dialog-danger" : "confirm-dialog-primary"}
          onClick={onConfirm}
          disabled={busy}
        >
          {busy && busyLabel !== undefined ? busyLabel : confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
