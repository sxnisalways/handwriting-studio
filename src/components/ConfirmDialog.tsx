import React, { useEffect, useId, useRef } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  detail?: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  confirmTestId?: string;
  cancelTestId?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Accessible native modal confirmation dialog built on <dialog>.
 * Uses showModal() for native top-layer focus containment, Esc dismissal,
 * and automatic focus restoration without redundant ARIA dialog roles.
 */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  description,
  detail,
  confirmLabel,
  cancelLabel = 'ยกเลิก (Cancel)',
  tone = 'danger',
  confirmTestId = 'confirm-dialog-confirm',
  cancelTestId = 'confirm-dialog-cancel',
  onConfirm,
  onCancel,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        dialog.returnValue = '';
        if (typeof dialog.showModal === 'function') {
          dialog.showModal();
        } else {
          dialog.setAttribute('open', '');
        }
      }
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') {
        dialog.close();
      } else {
        dialog.removeAttribute('open');
      }
    }
  }, [open]);

  // Fallback light-dismiss for browsers without <dialog closedby="any"> (e.g. Safari)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || typeof HTMLDialogElement === 'undefined') return;
    if ('closedBy' in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    const onPointerDown = (e: PointerEvent) => {
      if (!dialog.open) return;
      pressedOutside = isOutside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!dialog.open) return;
      if (pressedOutside && isOutside(e)) {
        dialog.close('cancel');
      }
      pressedOutside = false;
    };

    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
    return () => {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  const handleClose = () => {
    const dialog = dialogRef.current;
    const result = dialog?.returnValue ?? '';
    if (dialog) {
      dialog.returnValue = '';
    }
    if (result === 'confirm') {
      onConfirm();
    } else {
      onCancel();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      data-testid="confirm-dialog"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onClose={handleClose}
      onCancel={(e) => {
        e.preventDefault();
        dialogRef.current?.close('cancel');
      }}
      {...({ closedby: 'any' } as Record<string, string>)}
      className="confirm-dialog m-auto w-[min(92vw,440px)] rounded-2xl border border-[#E2DCD0] bg-white p-0 text-[#1F2430] shadow-2xl"
    >
      <div className="p-5">
        <div className="flex items-start gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
              tone === 'danger'
                ? 'bg-red-50 text-red-700'
                : 'bg-[#E8EEF9] text-[#1A3C8B]'
            }`}
            aria-hidden="true"
          >
            {tone === 'danger' ? (
              <AlertTriangle className="h-5 w-5" />
            ) : (
              <RotateCcw className="h-5 w-5" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h1 id={titleId} className="text-base font-bold leading-snug text-[#1F2430]">
              {title}
            </h1>
            <p id={descId} className="mt-1.5 text-sm leading-relaxed text-[#4B5563]">
              {description}
            </p>
            {detail && (
              <p className="mt-2 rounded-xl border border-[#E8E2D5] bg-[#FAF8F3] px-3 py-2 text-xs font-medium text-[#5C6472]">
                {detail}
              </p>
            )}
          </div>
        </div>

        <form method="dialog" className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            type="submit"
            value="cancel"
            data-testid={cancelTestId}
            autoFocus
            className="touch-control inline-flex items-center justify-center rounded-xl border border-[#D8D0C0] bg-white px-4 py-2 text-sm font-semibold text-[#1F2430] transition hover:bg-[#F1EDE4]"
          >
            {cancelLabel}
          </button>
          <button
            type="submit"
            value="confirm"
            data-testid={confirmTestId}
            className={`touch-control inline-flex items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold text-white shadow-sm transition active:scale-[0.98] ${
              tone === 'danger'
                ? 'bg-[#B91C1C] hover:bg-[#991B1B]'
                : 'bg-[#1A3C8B] hover:bg-[#153173]'
            }`}
          >
            {confirmLabel}
          </button>
        </form>
      </div>
    </dialog>
  );
};
