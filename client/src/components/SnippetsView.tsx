import React, { useMemo, useState } from "react";
import {
  Check,
  CheckSquare,
  Code2,
  Copy,
  Edit3,
  Play,
  Plus,
  RefreshCw,
  Search,
  Server,
  Square,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { snippetExecOnHosts, terminalWrite } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";
import type {
  Snippet,
  SnippetExecHostResult,
  SplitPaneNode,
} from "../types";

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
  const saveSnippet = usePortusStore((s) => s.saveSnippet);
  const deleteSnippet = usePortusStore((s) => s.deleteSnippet);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [selectedGroup, setSelectedGroup] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Snippet CRUD modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<Snippet | null>(null);
  const [name, setName] = useState("");
  const [groupName, setGroupName] = useState("General");
  const [command, setCommand] = useState("");
  const [description, setDescription] = useState("");

  // Variable & Run Modal
  const [runTarget, setRunTarget] = useState<{
    snippet: Snippet;
    mode: "terminal" | "batch";
  } | null>(null);
  const [varValues, setVarValues] = useState<Record<string, string>>({});
  const [batchHostIds, setBatchHostIds] = useState<string[]>([]);
  const [executing, setExecuting] = useState(false);

  // Batch output drawer
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [execResults, setExecResults] = useState<SnippetExecHostResult[]>([]);
  const [drawerTitle, setDrawerTitle] = useState("");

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

  const handleCopyCommand = async (snip: Snippet) => {
    await navigator.clipboard.writeText(snip.command);
    setCopiedId(snip.id);
    setTimeout(() => setCopiedId(null), 1500);
  };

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
    setBatchHostIds(hosts.slice(0, 2).map((h) => h.id));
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

  const handleRunConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!runTarget) return;

    if (runTarget.mode === "terminal") {
      const rendered = renderCommandText(runTarget.snippet.command, varValues);
      setRunTarget(null);
      await executeInTerminal(rendered);
      return;
    }

    if (batchHostIds.length === 0) return;
    setExecuting(true);
    try {
      const results = await snippetExecOnHosts(
        runTarget.snippet.id,
        batchHostIds,
        varValues
      );
      setExecResults(results);
      setDrawerTitle(runTarget.snippet.name);
      setDrawerOpen(true);
      setRunTarget(null);
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("snippets.batchFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setExecuting(false);
    }
  };

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-canvas">
      <div className="pt-safe flex-1 overflow-y-auto px-4 pb-28 pt-4 sm:p-6">
        <div className="mx-auto w-full max-w-5xl space-y-5">
          {/* Header (Image 4) */}
          <div className="flex items-start justify-between gap-3">
            <div>
              <h1 className="text-[28px] font-bold leading-tight tracking-tight text-ink md:text-xl">
                {t("snippets.pageTitle")}
              </h1>
              <p className="mt-0.5 text-xs text-ink-secondary">
                {t("snippets.pageSubtitle")}
              </p>
            </div>
            <button
              type="button"
              onClick={() => openEditor(null)}
              className="flex shrink-0 items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white shadow-card transition hover:bg-brand-hover"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{t("snippets.newSnippet")}</span>
            </button>
          </div>

          {/* Search Bar */}
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("snippets.searchPlaceholder")}
              className="w-full rounded-xl border border-line bg-surface py-2.5 pl-10 pr-4 text-sm text-ink placeholder-ink-muted shadow-card outline-none focus:border-brand md:rounded-full md:text-xs"
            />
          </div>

          {/* Category Filter Pill Strip */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setSelectedGroup("ALL")}
              className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                selectedGroup === "ALL"
                  ? "bg-brand text-white shadow-sm"
                  : "border border-line bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink"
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
                    : "border border-line bg-surface text-ink-secondary hover:bg-surface-hover hover:text-ink"
                }`}
              >
                {grp}
              </button>
            ))}
          </div>

          {/* Inset Grouped Snippets Card */}
          {visibleSnippets.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-line-strong bg-surface/60 py-14 text-center">
              <Code2 className="mx-auto h-9 w-9 text-ink-muted" />
              <p className="mt-3 text-sm font-semibold text-ink">
                {t("snippets.empty")}
              </p>
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-card">
              {visibleSnippets.map((snip, idx) => (
                <div
                  key={snip.id}
                  className={`p-4 transition hover:bg-surface-hover/60 ${
                    idx > 0 ? "border-t border-line" : ""
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[15px] font-bold text-ink">
                          {snip.name}
                        </span>
                        <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-[10px] font-semibold text-brand-text">
                          {snip.groupName}
                        </span>
                      </div>
                      {snip.description && (
                        <p className="mt-1 text-xs text-ink-secondary">
                          {snip.description}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleCopyCommand(snip)}
                        className="rounded-full p-1.5 text-ink-muted hover:bg-surface-muted hover:text-ink"
                        title={t("common.copy")}
                      >
                        {copiedId === snip.id ? (
                          <Check className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => openEditor(snip)}
                        className="rounded-full p-1.5 text-ink-muted hover:bg-surface-muted hover:text-ink"
                        title={t("snippets.editTitle")}
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteSnippet(snip.id)}
                        className="rounded-full p-1.5 text-ink-muted hover:bg-rose-500/12 hover:text-rose-500"
                        title={t("snippets.deleteTitle")}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <pre className="mt-3 overflow-x-auto rounded-xl border border-line bg-surface-muted p-3 font-mono text-[11px] text-ink">
                    {snip.command}
                  </pre>

                  {snip.variables.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {snip.variables.map((v) => (
                        <span
                          key={v}
                          className="rounded-full bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-600 dark:text-amber-300"
                        >
                          {`{{${v}}}`}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="mt-3.5 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => startRunFlow(snip, "terminal")}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-full border border-line-strong bg-surface px-3 py-2 text-xs font-semibold text-ink transition hover:bg-surface-hover"
                    >
                      <Terminal className="h-3.5 w-3.5 text-brand-text" />
                      <span>{t("snippets.sendActive")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => startRunFlow(snip, "batch")}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-full bg-brand px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-brand-hover"
                    >
                      <Play className="h-3.5 w-3.5" />
                      <span>{t("snippets.batchRun")}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Output Drawer */}
      {drawerOpen && (
        <div className="border-t border-line bg-surface shadow-[0_-8px_24px_rgba(15,23,42,0.12)]">
          <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
            <div className="flex items-center gap-2 text-xs font-bold text-ink">
              <Server className="h-4 w-4 text-brand-text" />
              <span>{t("snippets.outputTitle", { name: drawerTitle })}</span>
            </div>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="max-h-64 space-y-2.5 overflow-y-auto p-4">
            {execResults.map((res) => (
              <div
                key={res.hostId}
                className="rounded-xl border border-line bg-surface-muted p-3"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-ink">{res.hostName}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      res.error || (res.exitCode !== 0 && res.exitCode != null)
                        ? "bg-rose-500/15 text-rose-600 dark:text-rose-300"
                        : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                    }`}
                  >
                    {res.error
                      ? t("snippets.errorBadge")
                      : t("snippets.exitCode", { code: res.exitCode ?? 0 })}
                  </span>
                </div>
                {res.stdout && (
                  <pre className="mt-2 whitespace-pre-wrap font-mono text-[11px] text-ink">
                    {res.stdout}
                  </pre>
                )}
                {(res.stderr || res.error) && (
                  <pre className="mt-1 whitespace-pre-wrap font-mono text-[11px] text-rose-600 dark:text-rose-300">
                    {res.stderr || res.error}
                  </pre>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Snippet Editor Modal */}
      {editorOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm dark:bg-black/70">
          <form
            onSubmit={handleSave}
            className="w-full max-w-lg rounded-2xl border border-line bg-surface p-5 shadow-card"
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

            <div className="mt-5 flex justify-end gap-2">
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
          </form>
        </div>
      )}

      {/* Variable & Batch Host Prompt Modal */}
      {runTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm dark:bg-black/70">
          <form
            onSubmit={handleRunConfirm}
            className="w-full max-w-lg rounded-2xl border border-line bg-surface p-5 shadow-card"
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
                          onClick={() =>
                            setBatchHostIds((prev) =>
                              selected
                                ? prev.filter((id) => id !== h.id)
                                : [...prev, h.id]
                            )
                          }
                          className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                            selected
                              ? "bg-brand-soft text-brand-text"
                              : "text-ink-secondary hover:bg-surface-hover"
                          }`}
                        >
                          {selected ? (
                            <CheckSquare className="h-3.5 w-3.5 text-brand-text" />
                          ) : (
                            <Square className="h-3.5 w-3.5" />
                          )}
                          <span className="font-semibold">{h.name}</span>
                          <span className="ml-auto font-mono text-[10px] text-ink-muted">
                            {h.hostname}
                          </span>
                        </button>
                      );
                    })}
                  </div>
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
                disabled={
                  executing ||
                  (runTarget.mode === "batch" && batchHostIds.length === 0)
                }
                className="flex items-center gap-1.5 rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {executing && (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                )}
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
    </div>
  );
};
