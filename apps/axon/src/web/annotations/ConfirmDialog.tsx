import './confirm-dialog.css';
import { useEffect, useId, useRef } from 'react';

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onDismiss?: () => void;
}

export function ConfirmDialog({ request, onCancel }: {
  request?: ConfirmRequest;
  onCancel: () => void;
}) {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (request) {
      if (document.activeElement instanceof HTMLElement) {
        triggerRef.current = document.activeElement;
      }
      if (!dialog.open) {
        dialog.showModal();
      }
      requestAnimationFrame(() => cancelRef.current?.focus());
    } else if (dialog.open) {
      dialog.close();
      if (triggerRef.current?.isConnected) {
        triggerRef.current.focus();
      }
      triggerRef.current = null;
    }
  }, [request]);

  function dismiss() {
    onCancel();
    request?.onDismiss?.();
  }

  function confirm() {
    const action = request?.onConfirm;
    onCancel();
    action?.();
  }

  return (
    <dialog
      ref={dialogRef}
      className="annotation-confirm-dialog"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onCancel={event => {
        event.preventDefault();
        dismiss();
      }}
      onClick={event => {
        if (event.target === dialogRef.current) dismiss();
      }}
    >
      {request && (
        <div className="annotation-confirm-body">
          <h3 id={titleId}>{request.title}</h3>
          <p id={descId}>{request.message}</p>
          <div className="annotation-confirm-actions">
            <button
              ref={cancelRef}
              type="button"
              onClick={dismiss}
            >
              {request.cancelLabel || '取消'}
            </button>
            <button
              type="button"
              className={request.danger ? 'danger-action' : 'primary-action'}
              onClick={confirm}
            >
              {request.confirmLabel}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
