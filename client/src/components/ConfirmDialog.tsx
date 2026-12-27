import React, { useEffect } from "react";
import { AlertTriangle, Loader2, X } from "lucide-react";
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  tone?: "danger" | "warning" | "primary";
  loading?: boolean;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel,
  tone = "danger",
  loading = false,
  onConfirm,
  onCancel,
}) => {
  useEffect(() => {
    if (!open) return;
    const overlayId = pushBackOverlay(() => {
      if (!loading) onCancel();
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !loading) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      popBackOverlay(overlayId);
    };
  }, [open, loading, onCancel]);

  if (!open) return null;

  const iconToneClass =
    tone === "danger"
      ? "bg-rose-500/15 text-rose-500"
      : tone === "warning"
        ? "bg-amber-500/15 text-amber-500"
        : "bg-brand-soft text-brand-text";

  const confirmBtnClass =
    tone === "danger"
      ? "bg-rose-500 text-white hover:bg-rose-600"
      : tone === "warning"
        ? "bg-amber-500 text-white hover:bg-amber-600"
        : "bg-brand text-white hover:bg-brand-hover";

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65"
      onClick={() => {
        if (!loading) onCancel();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="liquid-glass-modal w-full max-w-sm rounded-3xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${iconToneClass}`}
          >
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-bold text-ink">{title}</h3>
            <p className="mt-1.5 whitespace-pre-wrap break-words text-xs leading-relaxed text-ink-secondary">
              {message}
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            aria-label={cancelLabel}
            className="rounded-full p-1 text-ink-muted transition hover:bg-surface-hover hover:text-ink disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            className="rounded-full border border-line bg-surface-muted px-4 py-2 text-xs font-semibold text-ink-secondary transition hover:bg-surface-hover hover:text-ink disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void onConfirm()}
            className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold shadow-sm transition disabled:opacity-60 ${confirmBtnClass}`}
          >
            {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            <span>{confirmLabel}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
