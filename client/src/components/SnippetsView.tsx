import React, { useMemo, useState } from "react";
import {
  CheckSquare,
  Code2,
  Edit3,
  Play,
  Plus,
  RefreshCw,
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

  const visibleSnippets = useMemo(
    () =>
      selectedGroup === "ALL"
        ? snippets
        : snippets.filter((s) => (s.groupName || "General") === selectedGroup),
    [snippets, selectedGroup]
  );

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
    <div className="relative flex h-full flex-col overflow-hidden">
      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-base font-semibold text-slate-100">
              {t("snippets.pageTitle")}
            </h1>
            <p className="mt-0.5 text-xs text-slate-400">
              {t("snippets.pageSubtitle")}
            </p>
          </div>
          <button
            type="button"
            onClick={() => openEditor(null)}
            className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500"
          >
            <Plus className="h-3.5 w-3.5" />
            {t("snippets.newSnippet")}
          </button>
        </div>

        {/* Group Filter */}
        <div className="mt-4 flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setSelectedGroup("ALL")}
            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
              selectedGroup === "ALL"
                ? "bg-[#1a2234] text-slate-100"
                : "text-slate-400 hover:bg-[#141b29]"
            }`}
          >
            {t("snippets.allCount", { count: snippets.length })}
          </button>
          {groups.map((grp) => (
            <button
              key={grp}
              type="button"
              onClick={() => setSelectedGroup(grp)}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                selectedGroup === grp
                  ? "bg-[#1a2234] text-slate-100"
                  : "text-slate-400 hover:bg-[#141b29]"
              }`}
            >
              {grp}
            </button>
          ))}
        </div>

        {/* Snippets Grid */}
        <div className="mt-5 grid grid-cols-1 gap-3.5 lg:grid-cols-2">
          {visibleSnippets.length === 0 ? (
            <div className="col-span-full rounded-xl border border-dashed border-slate-800 bg-[#111622]/50 py-12 text-center">
              <Code2 className="mx-auto h-8 w-8 text-slate-600" />
              <p className="mt-2 text-sm font-medium text-slate-300">
                {t("snippets.empty")}
              </p>
            </div>
          ) : (
            visibleSnippets.map((snip) => (
              <div
                key={snip.id}
                className="flex flex-col justify-between rounded-xl border border-slate-800/90 bg-[#111622] p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-slate-100">
                          {snip.name}
                        </span>
                        <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300">
                          {snip.groupName}
                        </span>
                      </div>
                      {snip.description && (
                        <p className="mt-1 text-xs text-slate-400">
                          {snip.description}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditor(snip)}
                        className="rounded p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                        title={t("snippets.editTitle")}
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void deleteSnippet(snip.id)}
                        className="rounded p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                        title={t("snippets.deleteTitle")}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <pre className="mt-3 overflow-x-auto rounded-lg border border-slate-800 bg-[#0b0e14] p-2.5 font-mono text-[11px] text-sky-200">
                    {snip.command}
                  </pre>

                  {snip.variables.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {snip.variables.map((v) => (
                        <span
                          key={v}
                          className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300"
                        >
                          {`{{${v}}}`}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="mt-4 flex items-center gap-2 border-t border-slate-800/80 pt-3">
                  <button
                    type="button"
                    onClick={() => startRunFlow(snip, "terminal")}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-[#161c2c] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-[#1e263b]"
                  >
                    <Terminal className="h-3.5 w-3.5 text-sky-400" />
                    {t("snippets.sendActive")}
                  </button>
                  <button
                    type="button"
                    onClick={() => startRunFlow(snip, "batch")}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
                  >
                    <Play className="h-3.5 w-3.5" />
                    {t("snippets.batchRun")}
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Output Drawer */}
      {drawerOpen && (
        <div className="border-t border-slate-700 bg-[#0e131d] shadow-2xl">
          <div className="flex items-center justify-between border-b border-slate-800 px-4 py-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
              <Server className="h-4 w-4 text-sky-400" />
              {t("snippets.outputTitle", { name: drawerTitle })}
            </div>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="rounded p-1 text-slate-400 hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="max-h-64 space-y-2 overflow-y-auto p-4">
            {execResults.map((res) => (
              <div
                key={res.hostId}
                className="rounded-lg border border-slate-800 bg-[#0b0e14] p-3"
              >
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-200">
                    {res.hostName}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                      res.error || (res.exitCode !== 0 && res.exitCode != null)
                        ? "bg-rose-500/20 text-rose-300"
                        : "bg-emerald-500/20 text-emerald-300"
                    }`}
                  >
                    {res.error
                      ? t("snippets.errorBadge")
                      : t("snippets.exitCode", { code: res.exitCode ?? 0 })}
                  </span>
                </div>
                {res.stdout && (
                  <pre className="mt-2 whitespace-pre-wrap font-mono text-[11px] text-slate-300">
                    {res.stdout}
                  </pre>
                )}
                {(res.stderr || res.error) && (
                  <pre className="mt-1 whitespace-pre-wrap font-mono text-[11px] text-rose-300">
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleSave}
            className="w-full max-w-lg rounded-xl border border-slate-700 bg-[#111622] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h2 className="text-sm font-semibold text-slate-100">
                {editing
                  ? t("snippets.editSnippet")
                  : t("snippets.createModalTitle")}
              </h2>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t("snippets.nameReq")}
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Check Disk Space"
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t("snippets.group")}
                  </label>
                  <input
                    type="text"
                    value={groupName}
                    onChange={(e) => setGroupName(e.target.value)}
                    placeholder="Diagnostics"
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t("snippets.commandReq")}
                </label>
                <textarea
                  rows={4}
                  value={command}
                  onChange={(e) => setCommand(e.target.value)}
                  placeholder="systemctl restart {{service}} && journalctl -u {{service}} -n 20"
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] p-2.5 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t("snippets.descOpt")}
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={!name.trim() || !command.trim()}
                className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {t("snippets.saveSnippet")}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Variable & Batch Host Prompt Modal */}
      {runTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleRunConfirm}
            className="w-full max-w-lg rounded-xl border border-slate-700 bg-[#111622] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h2 className="text-sm font-semibold text-slate-100">
                {runTarget.mode === "batch"
                  ? t("snippets.batchExecTitle", { name: runTarget.snippet.name })
                  : t("snippets.fillVarsTitle", { name: runTarget.snippet.name })}
              </h2>
              <button
                type="button"
                onClick={() => setRunTarget(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {runTarget.snippet.variables.length > 0 && (
                <div className="space-y-2.5">
                  <div className="text-xs font-semibold text-slate-300">
                    {t("snippets.placeholderVars")}
                  </div>
                  {runTarget.snippet.variables.map((v) => (
                    <div key={v}>
                      <label className="mb-1 block font-mono text-[11px] text-amber-300">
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
                        className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                      />
                    </div>
                  ))}
                </div>
              )}

              {runTarget.mode === "batch" && (
                <div>
                  <div className="mb-1.5 flex items-center justify-between text-xs font-semibold text-slate-300">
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
                      className="text-[11px] font-normal text-sky-400 hover:underline"
                    >
                      {batchHostIds.length === hosts.length
                        ? t("snippets.deselectAll")
                        : t("snippets.selectAll")}
                    </button>
                  </div>
                  <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-slate-800 bg-[#0b0e14] p-2">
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
                          className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs ${
                            selected
                              ? "bg-sky-500/15 text-sky-200"
                              : "text-slate-400 hover:bg-slate-800/60"
                          }`}
                        >
                          {selected ? (
                            <CheckSquare className="h-3.5 w-3.5 text-sky-400" />
                          ) : (
                            <Square className="h-3.5 w-3.5" />
                          )}
                          <span className="font-medium">{h.name}</span>
                          <span className="ml-auto font-mono text-[10px] text-slate-500">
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
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={
                  executing ||
                  (runTarget.mode === "batch" && batchHostIds.length === 0)
                }
                className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {executing && (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                )}
                {runTarget.mode === "batch"
                  ? t("snippets.executeOnCount", { count: batchHostIds.length })
                  : t("snippets.sendToTerminal")}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
