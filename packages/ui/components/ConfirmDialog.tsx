import React, { useLayoutEffect, useRef } from 'react';
import { useI18n } from '../i18n';

export function ConfirmDialog({
  titleId,
  describedBy,
  title,
  confirmDisabled,
  onConfirm,
  onCancel,
  children,
}: {
  titleId: string;
  describedBy: string;
  title: string;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);

  // Mount-only: the callbacks change identity on every 3s snapshot poll, and
  // reopening would steal focus. Closing before the node is removed returns
  // focus to the trigger.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="ws-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={describedBy}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      // A text selection dragged out of the body also clicks the dialog, so
      // require the press to start on the backdrop too.
      onMouseDown={(e) => {
        pressedBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (pressedBackdrop.current && e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="ws-modal-body">
        <h2 className="ws-modal-title" id={titleId}>
          {title}
        </h2>
        {children}
        {/* Cancel comes first so showModal() gives it the initial focus. */}
        <div className="ws-modal-actions">
          <button type="button" className="ws-btn" onClick={onCancel}>
            {t('settings.mode.confirm.cancel')}
          </button>
          <button type="button" className="ws-btn primary" disabled={confirmDisabled} onClick={onConfirm}>
            {t('settings.mode.confirm.ok')}
          </button>
        </div>
      </div>
    </dialog>
  );
}
