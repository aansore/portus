import React, { useMemo, useState } from "react";
import { X } from "lucide-react";
import { useI18n } from "../i18n";
import { usePortusStore } from "../store/usePortusStore";
import type {
  Host,
  HostAuthType,
  HostGroup,
  HostProtocol,
  ProxyType,
} from "../types";

interface HostModalProps {
  open: boolean;
  editingHost: Host | null;
  defaultGroupId?: string | null;
  onClose: () => void;
}

function buildGroupOptions(
  groups: HostGroup[],
  parentId: string | null = null,
  depth = 0
): Array<{ id: string; label: string }> {
  const result: Array<{ id: string; label: string }> = [];
  const children = groups
    .filter((g) => (g.parentId ?? null) === parentId)
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const child of children) {
    result.push({
      id: child.id,
      label: `${"— ".repeat(depth)}${child.name}`,
    });
    result.push(...buildGroupOptions(groups, child.id, depth + 1));
  }
  return result;
}

export const HostModal: React.FC<HostModalProps> = ({
  open,
  editingHost,
  defaultGroupId = null,
  onClose,
}) => {
  const { t } = useI18n();
  const hosts = usePortusStore((s) => s.hosts);
  const groups = usePortusStore((s) => s.groups);
  const keys = usePortusStore((s) => s.keys);
  const saveHost = usePortusStore((s) => s.saveHost);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [name, setName] = useState(editingHost?.name ?? "");
  const [hostname, setHostname] = useState(editingHost?.hostname ?? "");
  const [port, setPort] = useState(String(editingHost?.port ?? 22));
  const [username, setUsername] = useState(editingHost?.username ?? "root");
  const [groupId, setGroupId] = useState<string>(
    editingHost?.groupId ?? defaultGroupId ?? ""
  );
  const [tagsInput, setTagsInput] = useState(
    editingHost?.tags?.join(", ") ?? ""
  );
  const [pinned, setPinned] = useState(editingHost?.pinned ?? false);
  const [protocol, setProtocol] = useState<HostProtocol>(
    editingHost?.protocol ?? "ssh"
  );
  const [authType, setAuthType] = useState<HostAuthType>(
    editingHost?.authType ?? "key"
  );
  const [password, setPassword] = useState(editingHost?.password ?? "");
  const [keyId, setKeyId] = useState(editingHost?.keyId ?? "");
  const [certificate, setCertificate] = useState(
    editingHost?.certificate ?? ""
  );
  const [jumpHostId, setJumpHostId] = useState(editingHost?.jumpHostId ?? "");
  const [proxyType, setProxyType] = useState<ProxyType>(
    editingHost?.proxyType ?? "none"
  );
  const [proxyHost, setProxyHost] = useState(editingHost?.proxyHost ?? "");
  const [proxyPort, setProxyPort] = useState(
    editingHost?.proxyPort ? String(editingHost.proxyPort) : "1080"
  );
  const [proxyUsername, setProxyUsername] = useState(
    editingHost?.proxyUsername ?? ""
  );
  const [proxyPassword, setProxyPassword] = useState(
    editingHost?.proxyPassword ?? ""
  );
  const [agentForwarding, setAgentForwarding] = useState(
    editingHost?.agentForwarding ?? false
  );
  const [keepaliveIntervalSecs, setKeepaliveIntervalSecs] = useState(
    String(editingHost?.keepaliveIntervalSecs ?? 30)
  );
  const [autoReconnect, setAutoReconnect] = useState(
    editingHost?.autoReconnect ?? true
  );
  const [notes, setNotes] = useState(editingHost?.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const groupOptions = useMemo(() => buildGroupOptions(groups), [groups]);
  const availableJumpHosts = useMemo(
    () => hosts.filter((h) => h.id !== editingHost?.id),
    [hosts, editingHost?.id]
  );

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!name.trim() || !hostname.trim() || !username.trim()) {
      setError(t("hostModal.requiredErr"));
      return;
    }

    const parsedPort = Number(port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      setError(t("hostModal.portRangeErr"));
      return;
    }

    const tags = tagsInput
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean);

    const now = new Date().toISOString();
    const payload: Host = {
      id: editingHost?.id ?? "",
      name: name.trim(),
      hostname: hostname.trim(),
      port: parsedPort,
      username: username.trim(),
      groupId: groupId || null,
      tags,
      pinned,
      protocol,
      authType,
      password: authType === "password" ? password || null : null,
      keyId:
        authType === "key" || authType === "certificate"
          ? keyId || null
          : null,
      certificate: authType === "certificate" ? certificate || null : null,
      jumpHostId: jumpHostId || null,
      proxyType,
      proxyHost: proxyType !== "none" ? proxyHost.trim() || null : null,
      proxyPort:
        proxyType !== "none" && proxyPort ? Number(proxyPort) : null,
      proxyUsername:
        proxyType !== "none" ? proxyUsername.trim() || null : null,
      proxyPassword: proxyType !== "none" ? proxyPassword || null : null,
      agentForwarding,
      keepaliveIntervalSecs: Math.max(0, Number(keepaliveIntervalSecs) || 0),
      autoReconnect,
      notes: notes.trim() || null,
      createdAt: editingHost?.createdAt ?? now,
      updatedAt: now,
    };

    setSaving(true);
    try {
      await saveHost(payload);
      pushToast({
        kind: "success",
        title: editingHost
          ? t("hostModal.updatedToast")
          : t("hostModal.createdToast"),
        message: `${payload.name} (${payload.username}@${payload.hostname})`,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm sm:p-5">
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-slate-700/70 bg-[#111622] shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <h2 className="text-sm font-semibold text-slate-100">
            {editingHost
              ? t("hostModal.editModalTitle", { name: editingHost.name })
              : t("hostModal.createModalTitle")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 space-y-4 overflow-y-auto p-5">
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                {t("hostModal.displayNameReq")}
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="prod-web-01"
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                {t("hostModal.hostnameReq")}
              </label>
              <input
                type="text"
                value={hostname}
                onChange={(e) => setHostname(e.target.value)}
                placeholder="203.0.113.10"
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                {t("hostModal.usernameReq")}
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="ubuntu"
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  {t("hostModal.port")}
                </label>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  {t("hostModal.protocol")}
                </label>
                <select
                  value={protocol}
                  onChange={(e) => setProtocol(e.target.value as HostProtocol)}
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                >
                  <option value="ssh">SSH</option>
                  <option value="mosh">{t("hostModal.moshRoaming")}</option>
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                {t("hostModal.group")}
              </label>
              <select
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
              >
                <option value="">{t("hostModal.ungrouped")}</option>
                {groupOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                {t("hostModal.tags")}
              </label>
              <input
                type="text"
                value={tagsInput}
                onChange={(e) => setTagsInput(e.target.value)}
                placeholder="prod, eu-west, docker"
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
              />
            </div>
          </div>

          {/* Authentication */}
          <div className="rounded-lg border border-slate-800 bg-[#0b0e14] p-3.5 space-y-3">
            <div className="text-xs font-semibold text-slate-200">
              {t("hostModal.authType")}
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(
                [
                  { id: "key", label: t("hostModal.authKey") },
                  { id: "password", label: t("hostModal.authPassword") },
                  { id: "certificate", label: t("hostModal.authCertificate") },
                  { id: "agent", label: t("hostModal.authAgent") },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setAuthType(item.id)}
                  className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                    authType === item.id
                      ? "border-sky-500/60 bg-sky-500/15 text-sky-300"
                      : "border-slate-800 bg-[#111622] text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            {authType === "password" && (
              <div>
                <label className="mb-1 block text-xs text-slate-400">
                  {t("hostModal.sshPassword")}
                </label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full rounded-lg border border-slate-700 bg-[#111622] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
            )}

            {(authType === "key" || authType === "certificate") && (
              <div>
                <label className="mb-1 block text-xs text-slate-400">
                  {t("hostModal.keychainIdentity")}
                </label>
                <select
                  value={keyId}
                  onChange={(e) => setKeyId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#111622] px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                >
                  <option value="">{t("hostModal.selectKeyPlaceholder")}</option>
                  {keys.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.name} ({k.keyType.toUpperCase()} • {k.fingerprint.slice(0, 18)})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {authType === "certificate" && (
              <div>
                <label className="mb-1 block text-xs text-slate-400">
                  {t("hostModal.certLabel")}
                </label>
                <textarea
                  rows={3}
                  value={certificate}
                  onChange={(e) => setCertificate(e.target.value)}
                  placeholder="ssh-ed25519-cert-v01@openssh.com AAAA..."
                  className="w-full rounded-lg border border-slate-700 bg-[#111622] p-2.5 font-mono text-[11px] text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
            )}
          </div>

          {/* Jump Host & Proxy */}
          <div className="rounded-lg border border-slate-800 bg-[#0b0e14] p-3.5 space-y-3">
            <div className="text-xs font-semibold text-slate-200">
              {t("hostModal.bastionTitle")}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs text-slate-400">
                  {t("hostModal.proxyJumpLabel")}
                </label>
                <select
                  value={jumpHostId}
                  onChange={(e) => setJumpHostId(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[#111622] px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                >
                  <option value="">{t("hostModal.directConn")}</option>
                  {availableJumpHosts.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name} ({h.username}@{h.hostname})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs text-slate-400">
                  {t("hostModal.proxyTunnelType")}
                </label>
                <select
                  value={proxyType}
                  onChange={(e) => setProxyType(e.target.value as ProxyType)}
                  className="w-full rounded-lg border border-slate-700 bg-[#111622] px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                >
                  <option value="none">{t("hostModal.proxyNone")}</option>
                  <option value="http">{t("hostModal.proxyHttp")}</option>
                  <option value="socks5">{t("hostModal.proxySocks5")}</option>
                </select>
              </div>
            </div>

            {proxyType !== "none" && (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <input
                  type="text"
                  value={proxyHost}
                  onChange={(e) => setProxyHost(e.target.value)}
                  placeholder={t("hostModal.proxyHost")}
                  className="col-span-2 rounded-lg border border-slate-700 bg-[#111622] px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-sky-500 sm:col-span-1"
                />
                <input
                  type="number"
                  value={proxyPort}
                  onChange={(e) => setProxyPort(e.target.value)}
                  placeholder="1080"
                  className="rounded-lg border border-slate-700 bg-[#111622] px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                />
                <input
                  type="text"
                  value={proxyUsername}
                  onChange={(e) => setProxyUsername(e.target.value)}
                  placeholder={t("hostModal.proxyUserOpt")}
                  className="rounded-lg border border-slate-700 bg-[#111622] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-500"
                />
                <input
                  type="password"
                  value={proxyPassword}
                  onChange={(e) => setProxyPassword(e.target.value)}
                  placeholder={t("hostModal.proxyPassOpt")}
                  className="rounded-lg border border-slate-700 bg-[#111622] px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
            )}
          </div>

          {/* Connection Options */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-300">
                {t("hostModal.keepalive")}
              </label>
              <input
                type="number"
                min={0}
                value={keepaliveIntervalSecs}
                onChange={(e) => setKeepaliveIntervalSecs(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
              />
            </div>

            <label className="flex items-center gap-2 rounded-lg border border-slate-800 bg-[#0b0e14] px-3 py-2 text-xs text-slate-200">
              <input
                type="checkbox"
                checked={agentForwarding}
                onChange={(e) => setAgentForwarding(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-sky-500"
              />
              {t("hostModal.agentForwarding")}
            </label>

            <label className="flex items-center gap-2 rounded-lg border border-slate-800 bg-[#0b0e14] px-3 py-2 text-xs text-slate-200">
              <input
                type="checkbox"
                checked={autoReconnect}
                onChange={(e) => setAutoReconnect(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-sky-500"
              />
              {t("hostModal.autoReconnect")}
            </label>
          </div>

          <div className="flex items-center justify-between gap-4">
            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={pinned}
                onChange={(e) => setPinned(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-sky-500"
              />
              {t("hostModal.pinQuickAccess")}
            </label>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-300">
              {t("hostModal.notes")}
            </label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t("hostModal.notesPlaceholder")}
              className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] p-2.5 text-xs text-slate-100 outline-none focus:border-sky-500"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 border-t border-slate-800 pt-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-60"
            >
              {saving
                ? t("common.saving")
                : editingHost
                  ? t("hostModal.saveChanges")
                  : t("hostModal.saveHost")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
