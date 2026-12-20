import React, { useEffect, useState } from "react";
import { FileText, RefreshCw, Save, X } from "lucide-react";
import { useI18n } from "../i18n";
import { sftpReadText, sftpWriteText } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";

interface RemoteEditorModalProps {
  open: boolean;
  sftpId: string;
  remotePath: string;
  onClose: () => void;
  onSaved?: () => void;
}

export const RemoteEditorModal: React.FC<RemoteEditorModalProps> = ({
  open,
  sftpId,
  remotePath,
  onClose,
  onSaved,
}) => {
  const { t } = useI18n();
  const pushToast = usePortusStore((s) => s.pushToast);

  const [content, setContent] = useState("");
  const [originalContent, setOriginalContent] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !sftpId || !remotePath) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    sftpReadText(sftpId, remotePath)
      .then((text) => {
        if (cancelled) return;
        setContent(text);
        setOriginalContent(text);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, sftpId, remotePath]);

  const isDirty = content !== originalContent;

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      await sftpWriteText(sftpId, remotePath, content);
      setOriginalContent(content);
      pushToast({
        kind: "success",
        title: t("editor.saved"),
        message: remotePath,
      });
      onSaved?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const lineCount = content.split("\n").length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-6">
      <div className="flex h-[82vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-700/70 bg-[#111622] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <FileText className="h-4 w-4 shrink-0 text-sky-400" />
            <span className="truncate font-mono text-xs font-medium text-slate-100">
              {remotePath}
            </span>
            {isDirty && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                {t("editor.modified")}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving || loading || !isDirty}
              onClick={() => void handleSave()}
              className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50"
            >
              {saving ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {t("common.save")}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="relative flex-1 overflow-hidden bg-[#0b0e14]">
          {loading ? (
            <div className="flex h-full items-center justify-center text-xs text-slate-400">
              <RefreshCw className="mr-2 h-4 w-4 animate-spin text-sky-400" />
              {t("editor.reading")}
            </div>
          ) : (
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                  e.preventDefault();
                  if (isDirty) void handleSave();
                }
              }}
              spellCheck={false}
              className="h-full w-full resize-none bg-transparent p-4 font-mono text-xs leading-relaxed text-slate-200 outline-none"
            />
          )}
        </div>

        {error && (
          <div className="border-t border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        <div className="flex items-center justify-between border-t border-slate-800 px-4 py-2 font-mono text-[11px] text-slate-400">
          <span>
            {t("editor.footerStats", {
              lines: lineCount,
              chars: content.length,
            })}
          </span>
          <span>{t("editor.footerHint")}</span>
        </div>
      </div>
    </div>
  );
};
