import React, { useEffect, useMemo, useState } from "react";
import {
  CheckSquare,
  ChevronRight,
  Code2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Square,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";
import { terminalWrite } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";
import type { Snippet, SplitPaneNode } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";
import { HostIconBadge } from "./HostIconBadge";

function extractVariables(command: string): string[] {
  const matches = command.matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g);
  const set = new Set<string>();
  for (const m of matches) {
    set.add(m[1]);
  }
  return Array.from(set);
}

function findSessionIdForPane(
  node: SplitPaneNode,
  paneId: string
): string | null {
  if (node.type === "leaf") {
    return node.paneId === paneId ? node.sessionId : null;
  }
  return (
    findSessionIdForPane(node.first, paneId) ??
    findSessionIdForPane(node.second, paneId)
  );
}

export const SnippetsView: React.FC = () => {
  const { t } = useI18n();
  const snippets = usePortusStore((s) => s.snippets);
  const hosts = usePortusStore((s) => s.hosts);
  const tabs = usePortusStore((s) => s.tabs);
  const activeTabId = usePortusStore((s) => s.activeTabId);
  const batchExecJob = usePortusStore((s) => s.batchExecJob);
  const setBatchExecModalOpen = usePortusStore((s) => s.setBatchExecModalOpen);
  const startSnippetBatchExec = usePortusStore((s) => s.startSnippetBatchExec);
  const saveSnippet = usePortusStore((s) => s.saveSnippet);
  const deleteSnippet = usePortusStore((s) => s.deleteSnippet);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [selectedGroup, setSelectedGroup] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  // Snippet CRUD modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<Snippet | null>(null);
  const [name, setName] = useState("");
  const [groupName, setGroupName] = useState("General");
  const [command, setCommand] = useState("");
  const [description, setDescription] = useState("");

  // Delete confirmation dialog
  const [pendingDelete, setPendingDelete] = useState<Snippet | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Variable & Run Modal
  const [runTarget, setRunTarget] = useState<{
    snippet: Snippet;
    mode: "terminal" | "batch";
  } | null>(null);
  const [varValues, setVarValues] = useState<Record<string, string>>({});
  const [batchHostIds, setBatchHostIds] = useState<string[]>([]);
  const [batchSelectionError, setBatchSelectionError] = useState<string | null>(
    null
  );

  useEffect(() => {
    setBatchHostIds([]);
    setBatchSelectionError(null);
  }, [runTarget?.snippet.id]);

  useEffect(() => {
    if (!editorOpen) return;
    const id = pushBackOverlay(() => setEditorOpen(false));
    return () => popBackOverlay(id);
  }, [editorOpen]);

  useEffect(() => {
    if (!runTarget) return;
    const id = pushBackOverlay(() => setRunTarget(null));
    return () => popBackOverlay(id);
  }, [runTarget]);

  const groups = useMemo(() => {
    const set = new Set(snippets.map((s) => s.groupName || "General"));
    return Array.from(set).sort();
  }, [snippets]);

  const visibleSnippets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return snippets.filter((s) => {
      if (
        selectedGroup !== "ALL" &&
        (s.groupName || "General") !== selectedGroup
      ) {
        return false;
      }
      if (q) {
        const hay = `${s.name} ${s.groupName} ${s.command} ${
          s.description ?? ""
        }`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [snippets, selectedGroup, searchQuery]);

  const activeSessionId = useMemo(() => {
    const tab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
    if (!tab) return null;
    return findSessionIdForPane(tab.root, tab.focusedPaneId);
  }, [tabs, activeTabId]);

  const openEditor = (snip: Snippet | null) => {
    setEditing(snip);
    setName(snip?.name ?? "");
    setGroupName(snip?.groupName ?? "General");
    setCommand(snip?.command ?? "");
    setDescription(snip?.description ?? "");
    setEditorOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !command.trim()) return;
    const now = new Date().toISOString();
    const vars = extractVariables(command);
    try {
      await saveSnippet({
        id: editing?.id ?? "",
        name: name.trim(),
        groupName: groupName.trim() || "General",
        command: command.trim(),
        description: description.trim() || null,
        variables: vars,
        createdAt: editing?.createdAt ?? now,
        updatedAt: now,
      });
      setEditorOpen(false);
      pushToast({
        kind: "success",
        title: editing ? t("snippets.updatedToast") : t("snippets.createdToast"),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("snippets.saveFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    try {
      await deleteSnippet(pendingDelete.id);
      if (editing?.id === pendingDelete.id) {
        setEditorOpen(false);
        setEditing(null);
      }
      setPendingDelete(null);
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("common.delete"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDeleting(false);
    }
  };

  const renderCommandText = (
    raw: string,
    vars: Record<string, string>
  ): string => {
    let out = raw;
    for (const [k, v] of Object.entries(vars)) {
      out = out.replace(new RegExp(`\\{\\{\\s*${k}\\s*\\}\\}`, "g"), v);
    }
    return out;
  };

  const startRunFlow = (snippet: Snippet, mode: "terminal" | "batch") => {
    const vars = snippet.variables?.length
      ? snippet.variables
      : extractVariables(snippet.command);
    const initialVars: Record<string, string> = {};
    vars.forEach((v) => {
      initialVars[v] = "";
    });

    if (mode === "terminal" && vars.length === 0) {
      void executeInTerminal(snippet.command);
      return;
    }

    setVarValues(initialVars);
    setBatchHostIds([]);
    setBatchSelectionError(null);
    setRunTarget({ snippet: { ...snippet, variables: vars }, mode });
  };

  const executeInTerminal = async (renderedCommand: string) => {
    if (!activeSessionId) {
      pushToast({
        kind: "warning",
        title: t("snippets.noActiveTerm"),
        message: t("snippets.noActiveTermMsg"),
      });
      return;
    }
    await terminalWrite(activeSessionId, `${renderedCommand}\r`);
    setActiveSection("terminal");
  };

  const handleRunConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!runTarget) return;

    if (runTarget.mode === "terminal") {
      const rendered = renderCommandText(runTarget.snippet.command, varValues);
      setRunTarget(null);
      void executeInTerminal(rendered);
      return;
    }

    if (batchHostIds.length === 0) {
      setBatchSelectionError(t("snippets.selectHostHint"));
      return;
    }
    const snippetToRun = runTarget.snippet;
    const selectedIds = [...batchHostIds];
    const varsSnapshot = { ...varValues };
    setRunTarget(null);
    setBatchSelectionError(null);
    void startSnippetBatchExec(snippetToRun, selectedIds, varsSnapshot);
  };

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      <div className="mobile-top-safe mobile-bottom-safe flex-1 overflow-y-auto px-4 sm:px-6 md:py-6">
        <div className="mx-auto w-full max-w-5xl space-y-5">
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-[28px] font-bold leading-tight tracking-tight text-ink md:text-xl">
              {t("snippets.pageTitle")}
            </h1>
            <div className="flex shrink-0 items-center gap-2">
              {batchExecJob && (
                <button
                  type="button"
                  onClick={() => setBatchExecModalOpen(true)}
                  className="liquid-glass-card flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold text-ink transition hover:bg-surface-hover"
                >
                  {batchExecJob.status === "running" && (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin text-brand-text" />
                  )}
                  <span>
                    {batchExecJob.status === "running"
                      ? t("snippets.batchRunning")
                      : t("snippets.batchReopenBtn")}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => openEditor(null)}
                className="flex shrink-0 items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white shadow-card transition hover:bg-brand-hover"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t("snippets.newSnippet")}</span>
              </button>
            </div>
          </div>

          {/* Search Bar */}
          <div className="liquid-glass-card flex items-center gap-2.5 rounded-full px-3.5 py-2.5 focus-within:border-brand">
            <Search
              className="h-4 w-4 shrink-0 text-ink-muted"
              aria-hidden="true"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("snippets.searchPlaceholder")}
              className="min-w-0 flex-1 bg-transparent text-sm text-ink placeholder-ink-muted outline-none md:text-xs"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label={t("hosts.clearFilter")}
                className="rounded-full p-0.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {/* Category Filter Pill Strip */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setSelectedGroup("ALL")}
              className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                selectedGroup === "ALL"
                  ? "bg-brand text-white shadow-sm"
                  : "liquid-glass-card text-ink-secondary hover:bg-surface-hover hover:text-ink"
              }`}
            >
              {t("snippets.allCount", { count: snippets.length })}
            </button>
            {groups.map((grp) => (
              <button
                key={grp}
                type="button"
                onClick={() => setSelectedGroup(grp)}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                  selectedGroup === grp
                    ? "bg-brand text-white shadow-sm"
                    : "liquid-glass-card text-ink-secondary hover:bg-surface-hover hover:text-ink"
                }`}
              >
                {grp}
              </button>
            ))}
          </div>

          {/* Minimal Name-Only Inset Grouped Snippets Card */}
          {visibleSnippets.length === 0 ? (
            <div className="liquid-glass-card rounded-3xl border-dashed py-14 text-center">
              <Code2 className="mx-auto h-9 w-9 text-ink-muted" />
              <p className="mt-3 text-sm font-semibold text-ink">
                {t("snippets.empty")}
              </p>
            </div>
          ) : (
            <div className="liquid-glass-card overflow-hidden rounded-3xl">
              {visibleSnippets.map((snip, idx) => (
                <div
                  key={snip.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => openEditor(snip)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openEditor(snip);
                    }
                  }}
                  className={`flex cursor-pointer items-center justify-between gap-3 px-4 py-3.5 transition hover:bg-surface-hover/70 active:bg-surface-hover ${
                    idx > 0 ? "border-t border-line" : ""
                  }`}
                >
                  <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ink">
                    {snip.name}
                  </span>

                  <div
                    className="flex shrink-0 items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => startRunFlow(snip, "terminal")}
                      className="rounded-full p-2 text-ink-muted transition hover:bg-brand-soft hover:text-brand-text"
                      title={t("snippets.sendActive")}
                      aria-label={t("snippets.sendActive")}
                    >
                      <Terminal className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => startRunFlow(snip, "batch")}
                      className="rounded-full p-2 text-ink-muted transition hover:bg-brand-soft hover:text-brand-text"
                      title={t("snippets.batchRun")}
                      aria-label={t("snippets.batchRun")}
                    >
                      <Play className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDelete(snip)}
                      className="rounded-full p-2 text-ink-muted transition hover:bg-rose-500/12 hover:text-rose-500"
                      title={t("snippets.deleteTitle")}
                      aria-label={t("snippets.deleteTitle")}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                    <ChevronRight className="h-4 w-4 text-ink-muted" />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Snippet Editor Modal */}
      {editorOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
          <form
            onSubmit={handleSave}
            className="liquid-glass-modal w-full max-w-lg rounded-3xl p-5"
          >
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h2 className="text-sm font-bold text-ink">
                {editing
                  ? t("snippets.editSnippet")
                  : t("snippets.createModalTitle")}
              </h2>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("snippets.nameReq")}
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Check Disk Space"
                    className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("snippets.group")}
                  </label>
                  <input
                    type="text"
                    value={groupName}
                    onChange={(e) => setGroupName(e.target.value)}
                    placeholder="Diagnostics"
                    className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-secondary">
                  {t("snippets.commandReq")}
                </label>
                <textarea
                  rows={4}
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="systemctl restart {{service}} && journalctl -u {{service}} -n 20"
                  className="w-full rounded-xl border border-line bg-surface-muted p-2.5 font-mono text-xs text-ink outline-none focus:border-brand"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-secondary">
                  {t("snippets.descOpt")}
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                />
              </div>
            </div>

            <div className="mt-5 flex items-center justify-between gap-2">
              <div>
                {editing && (
                  <button
                    type="button"
                    onClick={() => setPendingDelete(editing)}
                    className="inline-flex items-center gap-1.5 rounded-full border border-rose-500/35 bg-rose-500/10 px-4 py-1.5 text-xs font-semibold text-rose-600 transition hover:bg-rose-500/20 dark:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{t("common.delete")}</span>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary"
                >
                  {t("common.cancel")}
                </button>
                <button
                  type="submit"
                  disabled={!name.trim() || !command.trim()}
                  className="rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
                >
                  {t("snippets.saveSnippet")}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* Variable & Batch Host Prompt Modal */}
      {runTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
          <form
            onSubmit={handleRunConfirm}
            className="liquid-glass-modal w-full max-w-lg rounded-3xl p-5"
          >
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h2 className="text-sm font-bold text-ink">
                {runTarget.mode === "batch"
                  ? t("snippets.batchExecTitle", { name: runTarget.snippet.name })
                  : t("snippets.fillVarsTitle", { name: runTarget.snippet.name })}
              </h2>
              <button
                type="button"
                onClick={() => setRunTarget(null)}
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {runTarget.snippet.variables.length > 0 && (
                <div className="space-y-2.5">
                  <div className="text-xs font-semibold text-ink-secondary">
                    {t("snippets.placeholderVars")}
                  </div>
                  {runTarget.snippet.variables.map((v) => (
                    <div key={v}>
                      <label className="mb-1 block font-mono text-[11px] font-semibold text-amber-600 dark:text-amber-300">
                        {`{{${v}}}`}
                      </label>
                      <input
                        type="text"
                        value={varValues[v] ?? ""}
                        onChange={(e) =>
                          setVarValues((prev) => ({
                            ...prev,
                            [v]: e.target.value,
                          }))
                        }
                        placeholder={t("snippets.valueForVar", { name: v })}
                        className="w-full rounded-xl border border-line bg-surface-muted px-3 py-1.5 font-mono text-xs text-ink outline-none focus:border-brand"
                      />
                    </div>
                  ))}
                </div>
              )}

              {runTarget.mode === "batch" && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-ink-secondary">
                    <span>
                      {t("snippets.targetHostsCount", {
                        count: batchHostIds.length,
                      })}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setBatchHostIds(
                          batchHostIds.length === hosts.length
                            ? []
                            : hosts.map((h) => h.id)
                        )
                      }
                      className="text-[11px] font-semibold text-brand-text hover:underline"
                    >
                      {batchHostIds.length === hosts.length
                        ? t("snippets.deselectAll")
                        : t("snippets.selectAll")}
                    </button>
                  </div>
                  <div className="max-h-48 space-y-1 overflow-y-auto rounded-xl border border-line bg-surface-muted p-2">
                    {hosts.map((h) => {
                      const selected = batchHostIds.includes(h.id);
                      return (
                        <button
                          key={h.id}
                          type="button"
                          onClick={() => {
                            setBatchSelectionError(null);
                            setBatchHostIds((prev) =>
                              selected
                                ? prev.filter((id) => id !== h.id)
                                : [...prev, h.id]
                            );
                          }}
                          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                            selected
                              ? "bg-brand-soft text-brand-text"
                              : "text-ink-secondary hover:bg-surface-hover"
                          }`}
                        >
                          {selected ? (
                            <CheckSquare className="h-3.5 w-3.5 shrink-0 text-brand-text" />
                          ) : (
                            <Square className="h-3.5 w-3.5 shrink-0" />
                          )}
                          <HostIconBadge
                            icon={h.icon}
                            seed={h.id || h.name}
                            size="xs"
                          />
                          <span className="truncate font-semibold">{h.name}</span>
                          <span className="ml-auto shrink-0 font-mono text-[10px] text-ink-muted">
                            {h.hostname}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  {(batchHostIds.length === 0 || batchSelectionError) && (
                    <p
                      role="alert"
                      className="mt-1.5 text-[11px] font-medium text-amber-600 dark:text-amber-300"
                    >
                      {batchSelectionError || t("snippets.selectHostHint")}
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRunTarget(null)}
                className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={runTarget.mode === "batch" && batchHostIds.length === 0}
                title={
                  runTarget.mode === "batch" && batchHostIds.length === 0
                    ? t("snippets.selectHostHint")
                    : undefined
                }
                className="flex items-center gap-1.5 rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span>
                  {runTarget.mode === "batch"
                    ? t("snippets.executeOnCount", { count: batchHostIds.length })
                    : t("snippets.sendToTerminal")}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={t("confirm.deleteSnippetTitle")}
        message={t("confirm.deleteSnippetMessage", {
          name: pendingDelete?.name ?? "",
        })}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        loading={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          if (!deleting) setPendingDelete(null);
        }}
      />
    </div>
  );
};
