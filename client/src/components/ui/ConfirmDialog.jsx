import React, { useEffect, useRef } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import Button from './Button.jsx';

/**
 * Accessible confirmation modal for destructive account security and management actions.
 */
export default function ConfirmDialog({
  isOpen,
  title = 'Confirm Action',
  description = 'Are you sure you want to continue?',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  confirmVariant = 'danger',
  isLoading = false,
  onConfirm,
  onCancel,
}) {
  const cancelBtnRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return undefined;
    cancelBtnRef.current?.focus();

    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !isLoading) {
        onCancel?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isLoading, onCancel]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 dark:bg-black/80 backdrop-blur-md animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
      aria-describedby="confirm-dialog-description"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isLoading) {
          onCancel?.();
        }
      }}
    >
      <div className="relative w-full max-w-md bg-sv-elevated border border-sv-border rounded-3xl p-6 sm:p-7 shadow-2xl shadow-black/25 dark:shadow-black/85">
        <button
          type="button"
          onClick={() => !isLoading && onCancel?.()}
          disabled={isLoading}
          aria-label="Close confirmation dialog"
          className="absolute right-4 top-4 p-2 rounded-xl text-sv-text-muted hover:text-sv-text hover:bg-sv-subtle transition-colors disabled:opacity-50"
        >
          <X className="w-4 h-4" />
        </button>

        <div className="w-11 h-11 rounded-2xl bg-red-500/12 border border-red-500/25 text-red-600 dark:text-red-400 flex items-center justify-center mb-4">
          <AlertTriangle className="w-5 h-5" />
        </div>

        <h3 id="confirm-dialog-title" className="text-lg font-bold text-sv-text tracking-tight">
          {title}
        </h3>
        <p id="confirm-dialog-description" className="text-xs text-sv-text-muted mt-1.5 leading-relaxed">
          {description}
        </p>

        <div className="mt-6 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5">
          <Button
            ref={cancelBtnRef}
            variant="outline"
            size="sm"
            onClick={() => onCancel?.()}
            disabled={isLoading}
            className="w-full sm:w-auto justify-center"
          >
            {cancelLabel}
          </Button>
          <Button
            variant={confirmVariant}
            size="sm"
            isLoading={isLoading}
            disabled={isLoading}
            onClick={() => onConfirm?.()}
            className="w-full sm:w-auto justify-center"
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
