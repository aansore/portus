import React, { useState } from "react";
import {
  Activity,
  Edit3,
  Info,
  Network,
  Play,
  Plus,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { isTauriRuntime } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";
import type { ForwardType, PortForwardRule } from "../types";

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

export const PortForwardView: React.FC = () => {
  const { t } = useI18n();
  const tunnels = usePortusStore((s) => s.tunnels);
  const tunnelStats = usePortusStore((s) => s.tunnelStats);
  const hosts = usePortusStore((s) => s.hosts);
  const saveTunnel = usePortusStore((s) => s.saveTunnel);
  const deleteTunnel = usePortusStore((s) => s.deleteTunnel);
  const startTunnel = usePortusStore((s) => s.startTunnel);
  const stopTunnel = usePortusStore((s) => s.stopTunnel);
  const pushToast = usePortusStore((s) => s.pushToast);

  const isTauri = isTauriRuntime();

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<PortForwardRule | null>(null);
  const [name, setName] = useState("");
  const [hostId, setHostId] = useState("");
  const [forwardType, setForwardType] = useState<ForwardType>("local");
  const [bindAddress, setBindAddress] = useState("127.0.0.1");
  const [bindPort, setBindPort] = useState("15432");
  const [targetHost, setTargetHost] = useState("127.0.0.1");
  const [targetPort, setTargetPort] = useState("5432");
  const [autoStart, setAutoStart] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const openEditor = (rule: PortForwardRule | null) => {
    setEditing(rule);
    setName(rule?.name ?? "");
    setHostId(rule?.hostId ?? hosts[0]?.id ?? "");
    setForwardType(rule?.forwardType ?? "local");
    setBindAddress(rule?.bindAddress ?? "127.0.0.1");
    setBindPort(String(rule?.bindPort ?? 15432));
    setTargetHost(rule?.targetHost ?? "127.0.0.1");
    setTargetPort(String(rule?.targetPort ?? 5432));
    setAutoStart(rule?.autoStart ?? false);
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !hostId) return;
    const now = new Date().toISOString();
    try {
      await saveTunnel({
        id: editing?.id ?? "",
        name: name.trim(),
        hostId,
        forwardType,
        bindAddress: bindAddress.trim() || "127.0.0.1",
        bindPort: Number(bindPort) || 1080,
        targetHost:
          forwardType === "dynamic" ? null : targetHost.trim() || "127.0.0.1",
        targetPort:
          forwardType === "dynamic" ? null : Number(targetPort) || 80,
        autoStart,
        createdAt: editing?.createdAt ?? now,
        updatedAt: now,
      });
      setModalOpen(false);
      pushToast({
        kind: "success",
        title: editing ? t("tunnels.updatedToast") : t("tunnels.createdToast"),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("tunnels.saveFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleToggle = async (rule: PortForwardRule, isActive: boolean) => {
    setTogglingId(rule.id);
    try {
      if (isActive) {
        await stopTunnel(rule.id);
      } else {
        await startTunnel(rule.id);
      }
    } catch (err) {
      pushToast({
        kind: "error",
        title: isActive
          ? t("tunnels.toggleStopFailed")
          : t("tunnels.toggleStartFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTogglingId(null);
    }
  };

  const hostMap = new Map(hosts.map((h) => [h.id, h]));

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-base font-semibold text-slate-100">
            {t("tunnels.pageTitle")}
          </h1>
          <p className="mt-0.5 text-xs text-slate-400">
            {t("tunnels.pageSubtitle")}
          </p>
        </div>

        <button
          type="button"
          onClick={() => openEditor(null)}
          className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500"
        >
          <Plus className="h-3.5 w-3.5" />
          {t("tunnels.newRuleBtn")}
        </button>
      </div>

      {!isTauri && (
        <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-sky-500/30 bg-sky-500/10 p-3.5 text-xs text-sky-200">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
          <div>
            <span className="font-semibold">{t("tunnels.webNoteBold")}</span>{" "}
            {t("tunnels.webNoteDetail")}
          </div>
        </div>
      )}

      <div className="mt-6 space-y-3">
        {tunnels.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 bg-[#111622]/50 py-12 text-center">
            <Network className="mx-auto h-8 w-8 text-slate-600" />
            <p className="mt-2 text-sm font-medium text-slate-300">
              {t("tunnels.emptyTitle")}
            </p>
          </div>
        ) : (
          tunnels.map((rule) => {
            const stats = tunnelStats[rule.id];
            const active = Boolean(stats?.active);
            const host = hostMap.get(rule.hostId);
            const flagLabel =
              rule.forwardType === "local"
                ? "-L"
                : rule.forwardType === "remote"
                  ? "-R"
                  : "-D SOCKS5";

            return (
              <div
                key={rule.id}
                className="flex flex-col justify-between gap-4 rounded-xl border border-slate-800/90 bg-[#111622] p-4 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`h-2.5 w-2.5 rounded-full ${
                        active ? "bg-emerald-400" : "bg-slate-600"
                      }`}
                    />
                    <span className="text-sm font-semibold text-slate-100">
                      {rule.name}
                    </span>
                    <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-sky-300">
                      {flagLabel}
                    </span>
                    {host && (
                      <span className="text-xs text-slate-400">
                        {t("hosts.viaJump", { name: host.name })}
                      </span>
                    )}
                  </div>

                  <div className="font-mono text-xs tabular-nums text-slate-300">
                    {rule.bindAddress}:{rule.bindPort}
                    {rule.forwardType !== "dynamic" &&
                      ` → ${rule.targetHost}:${rule.targetPort}`}
                  </div>

                  {stats && (
                    <div className="flex flex-wrap items-center gap-4 font-mono text-[11px] tabular-nums text-slate-400">
                      <span className="flex items-center gap-1">
                        <Activity className="h-3 w-3 text-emerald-400" />
                        {t("tunnels.activeConn", {
                          count: stats.activeConnections,
                        })}
                      </span>
                      <span>TX: {formatBytes(stats.bytesTx)}</span>
                      <span>RX: {formatBytes(stats.bytesRx)}</span>
                      {stats.error && (
                        <span className="text-rose-400">{stats.error}</span>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    disabled={togglingId === rule.id || (!isTauri && !active)}
                    onClick={() => void handleToggle(rule, active)}
                    title={
                      !isTauri && !active
                        ? t("tunnels.nativeOnlyTip")
                        : undefined
                    }
                    className={`flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
                      active
                        ? "bg-rose-500/20 text-rose-200 hover:bg-rose-500/30"
                        : "bg-emerald-600 text-white hover:bg-emerald-500"
                    } disabled:cursor-not-allowed disabled:opacity-45`}
                  >
                    {active ? (
                      <>
                        <Square className="h-3.5 w-3.5" />
                        {t("tunnels.stop")}
                      </>
                    ) : (
                      <>
                        <Play className="h-3.5 w-3.5" />
                        {t("tunnels.start")}
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditor(rule)}
                    className="rounded-lg border border-slate-700 p-2 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                    title={t("tunnels.editRuleTitle")}
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteTunnel(rule.id)}
                    className="rounded-lg border border-slate-700 p-2 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                    title={t("tunnels.deleteRuleTitle")}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleSave}
            className="w-full max-w-lg rounded-xl border border-slate-700 bg-[#111622] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h2 className="text-sm font-semibold text-slate-100">
                {editing
                  ? t("tunnels.editModalTitle")
                  : t("tunnels.createModalTitle")}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t("tunnels.ruleNameReq")}
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Prod Postgres"
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t("tunnels.sshHostReq")}
                  </label>
                  <select
                    value={hostId}
                    onChange={(e) => setHostId(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                  >
                    <option value="">{t("tunnels.chooseHost")}</option>
                    {hosts.map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.name} ({h.hostname})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t("tunnels.forwardMode")}
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: "local", label: t("tunnels.local") },
                      { id: "remote", label: t("tunnels.remote") },
                      { id: "dynamic", label: t("tunnels.socks5Label") },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setForwardType(m.id)}
                      className={`rounded-lg border py-1.5 text-xs font-medium transition ${
                        forwardType === m.id
                          ? "border-sky-500 bg-sky-500/15 text-sky-300"
                          : "border-slate-800 bg-[#0b0e14] text-slate-400"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t("tunnels.bindAddress")}
                  </label>
                  <input
                    type="text"
                    value={bindAddress}
                    onChange={(e) => setBindAddress(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t("tunnels.bindPort")}
                  </label>
                  <input
                    type="number"
                    value={bindPort}
                    onChange={(e) => setBindPort(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>
              </div>

              {forwardType !== "dynamic" && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-xs text-slate-300">
                      {t("tunnels.targetHost")}
                    </label>
                    <input
                      type="text"
                      value={targetHost}
                      onChange={(e) => setTargetHost(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs text-slate-300">
                      {t("tunnels.targetPort")}
                    </label>
                    <input
                      type="number"
                      value={targetPort}
                      onChange={(e) => setTargetPort(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                    />
                  </div>
                </div>
              )}

              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={autoStart}
                  onChange={(e) => setAutoStart(e.target.checked)}
                  className="accent-sky-500"
                />
                {t("tunnels.autoStart")}
              </label>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={!name.trim() || !hostId}
                className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {t("tunnels.saveRule")}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
