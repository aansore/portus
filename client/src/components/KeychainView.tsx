import React, { useState } from "react";
import {
  Check,
  Copy,
  Edit3,
  KeyRound,
  Plus,
  Send,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { keyDeployPublicKey, keyGenerateEd25519 } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";
import type { SshKey, SshKeyType } from "../types";

export const KeychainView: React.FC = () => {
  const { t } = useI18n();
  const keys = usePortusStore((s) => s.keys);
  const hosts = usePortusStore((s) => s.hosts);
  const saveKey = usePortusStore((s) => s.saveKey);
  const deleteKey = usePortusStore((s) => s.deleteKey);
  const refreshAllData = usePortusStore((s) => s.refreshAllData);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [genOpen, setGenOpen] = useState(false);
  const [genName, setGenName] = useState("");
  const [genPassphrase, setGenPassphrase] = useState("");
  const [genComment, setGenComment] = useState("");
  const [genBusy, setGenBusy] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [editingKey, setEditingKey] = useState<SshKey | null>(null);
  const [impName, setImpName] = useState("");
  const [impType, setImpType] = useState<SshKeyType>("ed25519");
  const [impPub, setImpPub] = useState("");
  const [impPriv, setImpPriv] = useState("");
  const [impPass, setImpPass] = useState("");
  const [impCert, setImpCert] = useState("");
  const [impBusy, setImpBusy] = useState(false);

  const [deployKey, setDeployKey] = useState<SshKey | null>(null);
  const [deployHostId, setDeployHostId] = useState("");
  const [deployBusy, setDeployBusy] = useState(false);

  const openKeyModal = (existing: SshKey | null) => {
    setEditingKey(existing);
    setImpName(existing?.name ?? "");
    setImpType(existing?.keyType ?? "ed25519");
    setImpPub(existing?.publicKey ?? "");
    setImpPriv(existing?.privateKey ?? "");
    setImpPass(existing?.passphrase ?? "");
    setImpCert(existing?.certificate ?? "");
    setImportOpen(true);
  };

  const handleCopyPublic = async (key: SshKey) => {
    await navigator.clipboard.writeText(key.publicKey);
    setCopiedId(key.id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!genName.trim()) return;
    setGenBusy(true);
    try {
      await keyGenerateEd25519(
        genName.trim(),
        genPassphrase || null,
        genComment.trim() || null
      );
      await refreshAllData();
      setGenOpen(false);
      setGenName("");
      setGenPassphrase("");
      setGenComment("");
      pushToast({
        kind: "success",
        title: t("keychain.generated"),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("keychain.genFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setGenBusy(false);
    }
  };

  const handleImportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!impName.trim() || !impPriv.trim()) return;
    setImpBusy(true);
    const now = new Date().toISOString();
    try {
      await saveKey({
        id: editingKey?.id ?? "",
        name: impName.trim(),
        keyType: impType,
        publicKey: impPub.trim(),
        privateKey: impPriv.trim(),
        passphrase: impPass || null,
        certificate: impCert.trim() || null,
        fingerprint: editingKey?.fingerprint ?? "",
        createdAt: editingKey?.createdAt ?? now,
        updatedAt: now,
      });
      setImportOpen(false);
      setEditingKey(null);
      setImpName("");
      setImpPub("");
      setImpPriv("");
      setImpPass("");
      setImpCert("");
      pushToast({
        kind: "success",
        title: editingKey ? t("keychain.updatedToast") : t("keychain.saved"),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("keychain.saveFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setImpBusy(false);
    }
  };

  const handleDeploySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deployKey || !deployHostId) return;
    setDeployBusy(true);
    try {
      const res = await keyDeployPublicKey(deployHostId, deployKey.id);
      pushToast({
        kind: res.success ? "success" : "error",
        title: res.success ? t("keychain.deployed") : t("keychain.deployFailed"),
        message: res.message,
      });
      if (res.success) setDeployKey(null);
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("keychain.deployFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDeployBusy(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-base font-semibold text-slate-100">
            {t("keychain.title")}
          </h1>
          <p className="mt-0.5 text-xs text-slate-400">
            {t("keychain.subtitle")}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => openKeyModal(null)}
            className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111622] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-[#1a2234]"
          >
            <Upload className="h-3.5 w-3.5" />
            {t("keychain.import")}
          </button>
          <button
            type="button"
            onClick={() => setGenOpen(true)}
            className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-500"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {t("keychain.generate")}
          </button>
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-3.5 lg:grid-cols-2">
        {keys.length === 0 ? (
          <div className="col-span-full rounded-xl border border-dashed border-slate-800 bg-[#111622]/50 py-12 text-center">
            <KeyRound className="mx-auto h-8 w-8 text-slate-600" />
            <p className="mt-2 text-sm font-medium text-slate-300">
              {t("keychain.emptyTitle")}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {t("keychain.emptyHint")}
            </p>
          </div>
        ) : (
          keys.map((key) => (
            <div
              key={key.id}
              className="rounded-xl border border-slate-800/90 bg-[#111622] p-4"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-sky-400" />
                    <span className="truncate text-sm font-semibold text-slate-100">
                      {key.name}
                    </span>
                    <span className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] uppercase text-sky-300">
                      {key.keyType}
                    </span>
                  </div>
                  <div className="mt-1 truncate font-mono text-[11px] text-slate-400">
                    {key.fingerprint}
                  </div>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => openKeyModal(key)}
                    title={t("keychain.editTitle")}
                    className="rounded-md p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void deleteKey(key.id)}
                    title={t("keychain.deleteTitle")}
                    className="rounded-md p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="mt-3 rounded-lg border border-slate-800 bg-[#0b0e14] p-2.5 font-mono text-[11px] text-slate-300 break-all line-clamp-2">
                {key.publicKey || t("keychain.pubDerivedHint")}
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">
                  {key.passphrase ? t("keychain.passProtected") : t("keychain.noPass")}
                  {key.certificate ? ` • ${t("keychain.certAttached")}` : ""}
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyPublic(key)}
                    className="flex items-center gap-1 rounded-lg border border-slate-700 bg-[#161c2c] px-2.5 py-1.5 text-xs text-slate-200 hover:bg-[#1e263b]"
                  >
                    {copiedId === key.id ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedId === key.id ? t("common.copied") : t("keychain.copyPubShort")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDeployKey(key);
                      setDeployHostId(hosts[0]?.id ?? "");
                    }}
                    className="flex items-center gap-1 rounded-lg bg-sky-600/20 px-2.5 py-1.5 text-xs font-medium text-sky-300 hover:bg-sky-600/30"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {t("keychain.deployToHost")}
                  </button>
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Ed25519 Generator Modal */}
      {genOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleGenerate}
            className="w-full max-w-md rounded-xl border border-slate-700 bg-[#111622] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h2 className="text-sm font-semibold text-slate-100">
                {t("keychain.genModalTitle")}
              </h2>
              <button
                type="button"
                onClick={() => setGenOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t("keychain.keyNameReq")}
                </label>
                <input
                  type="text"
                  autoFocus
                  value={genName}
                  onChange={(e) => setGenName(e.target.value)}
                  placeholder="prod-ops-ed25519"
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t("keychain.comment")}
                </label>
                <input
                  type="text"
                  value={genComment}
                  onChange={(e) => setGenComment(e.target.value)}
                  placeholder="ops@portus"
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t("keychain.passphrase")}
                </label>
                <input
                  type="password"
                  value={genPassphrase}
                  onChange={(e) => setGenPassphrase(e.target.value)}
                  placeholder={t("keychain.genPassPlaceholder")}
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setGenOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={genBusy || !genName.trim()}
                className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {genBusy ? t("keychain.generating") : t("keychain.genBtn")}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Import Key Modal */}
      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleImportSubmit}
            className="w-full max-w-lg rounded-xl border border-slate-700 bg-[#111622] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h2 className="text-sm font-semibold text-slate-100">
                {editingKey
                  ? t("keychain.editModalTitle", { name: editingKey.name })
                  : t("keychain.importModalTitle")}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setImportOpen(false);
                  setEditingKey(null);
                }}
                className="rounded p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t("keychain.keyNameReq")}
                  </label>
                  <input
                    type="text"
                    value={impName}
                    onChange={(e) => setImpName(e.target.value)}
                    placeholder="legacy-rsa"
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t("keychain.algorithm")}
                  </label>
                  <select
                    value={impType}
                    onChange={(e) => setImpType(e.target.value as SshKeyType)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                  >
                    <option value="ed25519">Ed25519</option>
                    <option value="rsa">RSA</option>
                    <option value="ecdsa">ECDSA</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t("keychain.privKeyLabel")}
                </label>
                <textarea
                  rows={5}
                  value={impPriv}
                  onChange={(e) => setImpPriv(e.target.value)}
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] p-2.5 font-mono text-[11px] text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-300">
                  {t("keychain.pubKeyLabel")}
                </label>
                <input
                  type="text"
                  value={impPub}
                  onChange={(e) => setImpPub(e.target.value)}
                  placeholder="ssh-ed25519 AAAA... user@host"
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t("keychain.passOptShort")}
                  </label>
                  <input
                    type="password"
                    value={impPass}
                    onChange={(e) => setImpPass(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-slate-300">
                    {t("keychain.certOptShort")}
                  </label>
                  <input
                    type="text"
                    value={impCert}
                    onChange={(e) => setImpCert(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={impBusy || !impName.trim() || !impPriv.trim()}
                className="flex items-center gap-1 rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                {impBusy ? t("common.saving") : t("keychain.saveKeyBtn")}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Deploy Public Key (ssh-copy-id) Modal */}
      {deployKey && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleDeploySubmit}
            className="w-full max-w-md rounded-xl border border-slate-700 bg-[#111622] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h2 className="text-sm font-semibold text-slate-100">
                {t("keychain.deployModalTitle")}
              </h2>
              <button
                type="button"
                onClick={() => setDeployKey(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-3 text-xs text-slate-400">
              {t("keychain.deployDesc", { name: deployKey.name })}
            </p>
            <div className="mt-3">
              <label className="mb-1 block text-xs text-slate-300">
                {t("keychain.targetHost")}
              </label>
              <select
                value={deployHostId}
                onChange={(e) => setDeployHostId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
              >
                <option value="">{t("keychain.chooseHost")}</option>
                {hosts.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name} ({h.username}@{h.hostname})
                  </option>
                ))}
              </select>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeployKey(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={deployBusy || !deployHostId}
                className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {deployBusy ? t("keychain.deploying") : t("keychain.deploy")}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
