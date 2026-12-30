import React, { useEffect, useMemo, useState } from "react";
import { ChevronLeft, Code2, Play, Search, X } from "lucide-react";
import { useI18n } from "../i18n";
import { extractSnippetVariables, renderSnippetCommand } from "../lib/batchExec";
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";
import { terminalWrite } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";
import type { Snippet } from "../types";

interface PaneSnippetModalProps {
  open: boolean;
  sessionId: string;
  paneTitle: string;
  onClose: () => void;
  onExecuted?: () => void;
}

export const PaneSnippetModal: React.FC<PaneSnippetModalProps> = ({
  open,
  sessionId,
  paneTitle,
  onClose,
  onExecuted,
}) => {
  const { t } = useI18n();
  const snippets = usePortusStore((s) => s.snippets);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Snippet | null>(null);
  const [varValues, setVarValues] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setSelected(null);
      setVarValues({});
      setSending(false);
      return;
    }
    const id = pushBackOverlay(onClose);
    return () => popBackOverlay(id);
  }, [open, onClose]);

  const filteredSnippets = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return snippets;
    return snippets.filter((s) =>
      `${s.name} ${s.groupName || ""} ${s.command} ${s.description ?? ""}`
        .toLowerCase()
        .includes(q)
    );
  }, [snippets, query]);

  const selectedVars = useMemo(() => {
    if (!selected) return [];
    return extractSnippetVariables(selected.command);
  }, [selected]);

  const renderedCommand = useMemo(() => {
    if (!selected) return "";
    return renderSnippetCommand(selected.command, varValues);
  }, [selected, varValues]);

  if (!open) return null;

  const executeSnippet = async (snippet: Snippet, vars: Record<string, string>) => {
    const cmd = renderSnippetCommand(snippet.command, vars);
    setSending(true);
    try {
      await terminalWrite(sessionId, `${cmd}\r`);
      pushToast({
        kind: "success",
        title: t("terminal.snippetSentToast", { name: snippet.name }),
      });
      onClose();
      onExecuted?.();
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("snippets.saveFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSending(false);
    }
  };

  const handleSelectSnippet = (snippet: Snippet) => {
    const vars = extractSnippetVariables(snippet.command);
    if (vars.length === 0) {
      void executeSnippet(snippet, {});
      return;
    }
    const initial: Record<string, string> = {};
    for (const v of vars) {
      initial[v] = "";
    }
    setVarValues(initial);
    setSelected(snippet);
  };

  const handleRunWithVars = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    void executeSnippet(selected, varValues);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65"
      onMouseDown={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onClick={onClose}
    >
      <div
        className="liquid-glass-modal flex max-h-[80dvh] w-full max-w-md flex-col overflow-hidden rounded-3xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            {selected ? (
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="rounded-full p-1 text-ink-secondary transition hover:bg-surface-hover hover:text-ink"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
            ) : (
              <Code2 className="h-4 w-4 shrink-0 text-brand-text" />
            )}
            <div className="min-w-0">
              <h3 className="truncate text-sm font-semibold text-ink">
                {selected ? selected.name : t("terminal.snippetPickerTitle")}
              </h3>
              <p className="truncate text-[11px] text-ink-muted">{paneTitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-1.5 text-ink-muted transition hover:bg-surface-hover hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {!selected ? (
          <div className="flex min-h-0 flex-1 flex-col p-4">
            <div className="relative mb-3">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
              <input
                type="text"
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("terminal.snippetSearchPlaceholder")}
                className="w-full rounded-xl border border-line bg-surface-muted py-2 pl-9 pr-3 text-xs text-ink placeholder-ink-muted outline-none focus:border-brand"
              />
            </div>

            <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto">
              {filteredSnippets.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-line px-4 py-8 text-center text-xs text-ink-muted">
                  {t("terminal.noSnippets")}
                </div>
              ) : (
                filteredSnippets.map((snip) => {
                  const vars = extractSnippetVariables(snip.command);
                  return (
                    <button
                      key={snip.id}
                      type="button"
                      disabled={sending}
                      onClick={() => handleSelectSnippet(snip)}
                      className="flex w-full items-center justify-between gap-2 rounded-2xl border border-line bg-surface-muted/70 px-3.5 py-2.5 text-left transition hover:border-brand/40 hover:bg-surface-hover disabled:opacity-50"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold text-ink">
                          {snip.name}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5">
                          <span className="rounded-full bg-surface px-1.5 py-0.5 text-[10px] text-ink-muted">
                            {snip.groupName || "General"}
                          </span>
                          {vars.length > 0 && (
                            <span className="rounded-full bg-brand-soft px-1.5 py-0.5 font-mono text-[10px] font-medium text-brand-text">
                              {`{{${vars.length}}}`}
                            </span>
                          )}
                        </div>
                      </div>
                      <Play className="h-3.5 w-3.5 shrink-0 text-brand-text" />
                    </button>
                  );
                })
              )}
            </div>
          </div>
        ) : (
          <form
            onSubmit={handleRunWithVars}
            className="flex min-h-0 flex-1 flex-col p-4"
          >
            <div className="mb-3 text-xs font-medium text-ink-secondary">
              {t("terminal.snippetFillVars")}
            </div>
            <div className="space-y-2.5 overflow-y-auto">
              {selectedVars.map((varName) => (
                <label key={varName} className="block">
                  <span className="mb-1 block font-mono text-[11px] font-semibold text-ink-secondary">
                    {`{{${varName}}}`}
                  </span>
                  <input
                    type="text"
                    value={varValues[varName] ?? ""}
                    onChange={(e) =>
                      setVarValues((prev) => ({
                        ...prev,
                        [varName]: e.target.value,
                      }))
                    }
                    className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 font-mono text-xs text-ink outline-none focus:border-brand"
                  />
                </label>
              ))}
              <pre className="portus-selectable mt-2 max-h-28 overflow-auto whitespace-pre-wrap rounded-xl border border-line bg-surface-muted p-2.5 font-mono text-[11px] text-ink">
                {renderedCommand}
              </pre>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary hover:bg-surface-hover"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={sending}
                className="inline-flex items-center gap-1.5 rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-hover disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{t("terminal.snippetRunNow")}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
