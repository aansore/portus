import React, { useEffect, useState } from "react";
import {
  Activity,
  ChevronLeft,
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
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";
import { isTauriRuntime } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";
import type { ForwardType, PortForwardRule } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";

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
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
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
  const [pendingDeleteTunnel, setPendingDeleteTunnel] =
    useState<PortForwardRule | null>(null);
  const [deletingTunnel, setDeletingTunnel] = useState(false);

  useEffect(() => {
    if (!modalOpen) return;
    const id = pushBackOverlay(() => setModalOpen(false));
    return () => popBackOverlay(id);
  }, [modalOpen]);

  const handleConfirmDeleteTunnel = async () => {
    if (!pendingDeleteTunnel) return;
    setDeletingTunnel(true);
    try {
      await deleteTunnel(pendingDeleteTunnel.id);
      setPendingDeleteTunnel(null);
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("common.delete"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDeletingTunnel(false);
    }
  };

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
    <div className="mobile-top-safe mobile-bottom-safe h-full overflow-y-auto px-4 sm:px-6 md:py-6">
      <div className="mx-auto max-w-5xl space-y-5">
        {/* Mobile Back Pill */}
        <div className="flex items-center md:hidden">
          <button
            type="button"
            onClick={() => setActiveSection("more")}
            className="liquid-glass-pill flex h-9 items-center gap-1 rounded-full px-3 text-xs font-semibold text-ink"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>{t("nav.more")}</span>
          </button>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-[28px] font-bold leading-tight tracking-tight text-ink md:text-xl">
              {t("tunnels.pageTitle")}
            </h1>
            <p className="mt-0.5 text-xs text-ink-secondary">
              {t("tunnels.pageSubtitle")}
            </p>
          </div>

          <button
            type="button"
            onClick={() => openEditor(null)}
            className="flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white shadow-card hover:bg-brand-hover"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t("tunnels.newRuleBtn")}</span>
          </button>
        </div>

        {!isTauri && (
          <div className="flex items-start gap-2.5 rounded-2xl border border-brand/30 bg-brand-soft p-3.5 text-xs text-brand-text">
            <Info className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <span className="font-semibold">{t("tunnels.webNoteBold")}</span>{" "}
              {t("tunnels.webNoteDetail")}
            </div>
          </div>
        )}

        <div className="space-y-3">
          {tunnels.length === 0 ? (
            <div className="liquid-glass-card rounded-3xl border-dashed py-14 text-center">
              <Network className="mx-auto h-9 w-9 text-ink-muted" />
              <p className="mt-3 text-sm font-semibold text-ink">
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
                  className="liquid-glass-card flex flex-col justify-between gap-4 rounded-3xl p-4 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`h-2.5 w-2.5 rounded-full ${
                          active ? "bg-emerald-500" : "bg-ink-muted/40"
                        }`}
                      />
                      <span className="text-[15px] font-bold text-ink">
                        {rule.name}
                      </span>
                      <span className="rounded-full bg-brand-soft px-2 py-0.5 font-mono text-[10px] font-semibold text-brand-text">
                        {flagLabel}
                      </span>
                      {host && (
                        <span className="text-xs text-ink-secondary">
                          {t("hosts.viaJump", { name: host.name })}
                        </span>
                      )}
                    </div>

                    <div className="font-mono text-xs tabular-nums text-ink-secondary">
                      {rule.bindAddress}:{rule.bindPort}
                      {rule.forwardType !== "dynamic" &&
                        ` → ${rule.targetHost}:${rule.targetPort}`}
                    </div>

                    {stats && (
                      <div className="flex flex-wrap items-center gap-4 font-mono text-[11px] tabular-nums text-ink-muted">
                        <span className="flex items-center gap-1">
                          <Activity className="h-3 w-3 text-emerald-500" />
                          {t("tunnels.activeConn", {
                            count: stats.activeConnections,
                          })}
                        </span>
                        <span>TX: {formatBytes(stats.bytesTx)}</span>
                        <span>RX: {formatBytes(stats.bytesRx)}</span>
                        {stats.error && (
                          <span className="text-rose-500">{stats.error}</span>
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
                      className={`flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold transition ${
                        active
                          ? "bg-rose-500/15 text-rose-600 hover:bg-rose-500/25 dark:text-rose-300"
                          : "bg-emerald-600 text-white hover:bg-emerald-500"
                      } disabled:cursor-not-allowed disabled:opacity-45`}
                    >
                      {active ? (
                        <>
                          <Square className="h-3.5 w-3.5" />
                          <span>{t("tunnels.stop")}</span>
                        </>
                      ) : (
                        <>
                          <Play className="h-3.5 w-3.5" />
                          <span>{t("tunnels.start")}</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditor(rule)}
                      className="rounded-full border border-line bg-surface-muted p-2 text-ink-secondary hover:bg-surface-hover hover:text-ink"
                      title={t("tunnels.editRuleTitle")}
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingDeleteTunnel(rule)}
                      className="rounded-full border border-line bg-surface-muted p-2 text-ink-secondary hover:bg-rose-500/12 hover:text-rose-500"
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
      </div>

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
          <form
            onSubmit={handleSave}
            className="liquid-glass-modal w-full max-w-lg rounded-3xl p-5"
          >
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h2 className="text-sm font-bold text-ink">
                {editing
                  ? t("tunnels.editModalTitle")
                  : t("tunnels.createModalTitle")}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("tunnels.ruleNameReq")}
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Prod Postgres"
                    className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("tunnels.sshHostReq")}
                  </label>
                  <select
                    value={hostId}
                    onChange={(e) => setHostId(e.target.value)}
                    className="w-full rounded-xl border border-line bg-surface-muted px-2.5 py-2 text-xs text-ink outline-none focus:border-brand"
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
                <label className="mb-1 block text-xs font-medium text-ink-secondary">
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
                      className={`rounded-full border py-1.5 text-xs font-semibold transition ${
                        forwardType === m.id
                          ? "border-brand bg-brand-soft text-brand-text"
                          : "border-line bg-surface-muted text-ink-secondary"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("tunnels.bindAddress")}
                  </label>
                  <input
                    type="text"
                    value={bindAddress}
                    onChange={(e) => setBindAddress(e.target.value)}
                    className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 font-mono text-xs text-ink outline-none focus:border-brand"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("tunnels.bindPort")}
                  </label>
                  <input
                    type="number"
                    value={bindPort}
                    onChange={(e) => setBindPort(e.target.value)}
                    className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 font-mono text-xs text-ink outline-none focus:border-brand"
                  />
                </div>
              </div>

              {forwardType !== "dynamic" && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-ink-secondary">
                      {t("tunnels.targetHost")}
                    </label>
                    <input
                      type="text"
                      value={targetHost}
                      onChange={(e) => setTargetHost(e.target.value)}
                      className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 font-mono text-xs text-ink outline-none focus:border-brand"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-ink-secondary">
                      {t("tunnels.targetPort")}
                    </label>
                    <input
                      type="number"
                      value={targetPort}
                      onChange={(e) => setTargetPort(e.target.value)}
                      className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 font-mono text-xs text-ink outline-none focus:border-brand"
                    />
                  </div>
                </div>
              )}

              <label className="flex items-center gap-2 text-xs font-medium text-ink-secondary">
                <input
                  type="checkbox"
                  checked={autoStart}
                  onChange={(e) => setAutoStart(e.target.checked)}
                  className="accent-blue-600"
                />
                <span>{t("tunnels.autoStart")}</span>
              </label>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={!name.trim() || !hostId}
                className="rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {t("tunnels.saveRule")}
              </button>
            </div>
          </form>
        </div>
      )}
      <ConfirmDialog
        open={Boolean(pendingDeleteTunnel)}
        title={t("confirm.deleteTunnelTitle")}
        message={t("confirm.deleteTunnelMessage", {
          name: pendingDeleteTunnel?.name ?? "",
        })}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        loading={deletingTunnel}
        onConfirm={handleConfirmDeleteTunnel}
        onCancel={() => {
          if (!deletingTunnel) setPendingDeleteTunnel(null);
        }}
      />
    </div>
  );
};
