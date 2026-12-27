import React, { useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronLeft,
  Copy,
  Edit3,
  KeyRound,
  Plus,
  Search,
  Send,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";
import { keyDeployPublicKey, keyGenerateEd25519 } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";
import type { SshKey, SshKeyType } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";

export const KeychainView: React.FC = () => {
  const { t } = useI18n();
  const keys = usePortusStore((s) => s.keys);
  const hosts = usePortusStore((s) => s.hosts);
  const saveKey = usePortusStore((s) => s.saveKey);
  const deleteKey = usePortusStore((s) => s.deleteKey);
  const refreshAllData = usePortusStore((s) => s.refreshAllData);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [searchQuery, setSearchQuery] = useState("");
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

  const [pendingDeleteKey, setPendingDeleteKey] = useState<SshKey | null>(null);
  const [deletingKey, setDeletingKey] = useState(false);

  useEffect(() => {
    if (!genOpen) return;
    const id = pushBackOverlay(() => setGenOpen(false));
    return () => popBackOverlay(id);
  }, [genOpen]);

  useEffect(() => {
    if (!importOpen) return;
    const id = pushBackOverlay(() => {
      setImportOpen(false);
      setEditingKey(null);
    });
    return () => popBackOverlay(id);
  }, [importOpen]);

  useEffect(() => {
    if (!deployKey) return;
    const id = pushBackOverlay(() => setDeployKey(null));
    return () => popBackOverlay(id);
  }, [deployKey]);

  const handleConfirmDeleteKey = async () => {
    if (!pendingDeleteKey) return;
    setDeletingKey(true);
    try {
      await deleteKey(pendingDeleteKey.id);
      setPendingDeleteKey(null);
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("common.delete"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDeletingKey(false);
    }
  };

  const filteredKeys = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return keys;
    return keys.filter((k) =>
      `${k.name} ${k.keyType} ${k.fingerprint}`.toLowerCase().includes(q)
    );
  }, [keys, searchQuery]);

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
    <div className="mobile-top-safe mobile-bottom-safe h-full overflow-y-auto px-4 sm:px-6 md:py-6">
      <div className="mx-auto w-full max-w-5xl space-y-5">
        {/* Mobile Back Pill + Action Pill Cluster */}
        <div className="flex items-center justify-between gap-2 md:hidden">
          <button
            type="button"
            onClick={() => setActiveSection("more")}
            className="liquid-glass-pill flex h-9 items-center gap-1 rounded-full px-3 text-xs font-semibold text-ink"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>{t("nav.more")}</span>
          </button>

          <div className="liquid-glass-pill flex items-center gap-1.5 rounded-full p-1">
            <button
              type="button"
              onClick={() => setGenOpen(true)}
              className="flex items-center gap-1 rounded-full bg-brand px-3 py-1.5 text-xs font-semibold text-white"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{t("keychain.generate")}</span>
            </button>
            <button
              type="button"
              onClick={() => openKeyModal(null)}
              className="flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:bg-surface-hover"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{t("keychain.import")}</span>
            </button>
          </div>
        </div>

        {/* Title Header */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-[28px] font-bold leading-tight tracking-tight text-ink md:text-xl">
              {t("keychain.title")}
            </h1>
            <p className="mt-0.5 text-xs text-ink-secondary">
              {t("keychain.subtitle")}
            </p>
          </div>

          <div className="hidden items-center gap-2 md:flex">
            <button
              type="button"
              onClick={() => openKeyModal(null)}
              className="liquid-glass-pill flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold text-ink transition hover:opacity-90"
            >
              <Upload className="h-3.5 w-3.5 text-ink-secondary" />
              <span>{t("keychain.import")}</span>
            </button>
            <button
              type="button"
              onClick={() => setGenOpen(true)}
              className="flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-brand-hover"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{t("keychain.generate")}</span>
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
            placeholder={t("keychain.searchPlaceholder")}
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

        {/* Keys Grid */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {filteredKeys.length === 0 ? (
            <div className="liquid-glass-card col-span-full rounded-3xl border-dashed py-14 text-center">
              <KeyRound className="mx-auto h-9 w-9 text-ink-muted" />
              <p className="mt-3 text-sm font-semibold text-ink">
                {t("keychain.emptyTitle")}
              </p>
              <p className="mt-1 text-xs text-ink-secondary">
                {t("keychain.emptyHint")}
              </p>
            </div>
          ) : (
            filteredKeys.map((key) => (
              <div
                key={key.id}
                className="liquid-glass-card flex flex-col justify-between rounded-3xl p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-600 dark:text-amber-400">
                        <KeyRound className="h-5 w-5" />
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-[15px] font-bold text-ink">
                            {key.name}
                          </span>
                          <span className="rounded-full bg-brand-soft px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-brand-text">
                            {key.keyType}
                          </span>
                        </div>
                        <div className="mt-1 truncate font-mono text-[11px] text-ink-muted">
                          {key.fingerprint}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openKeyModal(key)}
                        title={t("keychain.editTitle")}
                        className="rounded-full p-1.5 text-ink-muted hover:bg-surface-hover hover:text-ink"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingDeleteKey(key)}
                        title={t("keychain.deleteTitle")}
                        className="rounded-full p-1.5 text-ink-muted hover:bg-rose-500/12 hover:text-rose-500"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-3 line-clamp-2 break-all rounded-xl border border-line bg-surface-muted p-2.5 font-mono text-[11px] text-ink-secondary">
                    {key.publicKey || t("keychain.pubDerivedHint")}
                  </div>
                </div>

                <div className="mt-3.5 space-y-2.5 border-t border-line pt-3">
                  <div className="text-[11px] font-medium text-ink-muted">
                    {key.passphrase
                      ? t("keychain.passProtected")
                      : t("keychain.noPass")}
                    {key.certificate ? ` • ${t("keychain.certAttached")}` : ""}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => void handleCopyPublic(key)}
                      className="flex items-center justify-center gap-1.5 rounded-full border border-line-strong bg-surface px-3 py-2 text-xs font-semibold text-ink transition hover:bg-surface-hover"
                    >
                      {copiedId === key.id ? (
                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="h-3.5 w-3.5 text-ink-secondary" />
                      )}
                      <span className="truncate">
                        {copiedId === key.id
                          ? t("common.copied")
                          : t("keychain.copyPubShort")}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDeployKey(key);
                        setDeployHostId(hosts[0]?.id ?? "");
                      }}
                      className="flex items-center justify-center gap-1.5 rounded-full bg-brand px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-brand-hover"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span className="truncate">{t("keychain.deployToHost")}</span>
                    </button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Ed25519 Generator Modal */}
      {genOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
          <form
            onSubmit={handleGenerate}
            className="liquid-glass-modal w-full max-w-md rounded-3xl p-5"
          >
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h2 className="text-sm font-bold text-ink">
                {t("keychain.genModalTitle")}
              </h2>
              <button
                type="button"
                onClick={() => setGenOpen(false)}
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-secondary">
                  {t("keychain.keyNameReq")}
                </label>
                <input
                  type="text"
                  autoFocus
                  value={genName}
                  onChange={(e) => setGenName(e.target.value)}
                  placeholder="prod-ops-ed25519"
                  className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-secondary">
                  {t("keychain.comment")}
                </label>
                <input
                  type="text"
                  value={genComment}
                  onChange={(e) => setGenComment(e.target.value)}
                  placeholder="ops@portus"
                  className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 font-mono text-xs text-ink outline-none focus:border-brand"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-secondary">
                  {t("keychain.passphrase")}
                </label>
                <input
                  type="password"
                  value={genPassphrase}
                  onChange={(e) => setGenPassphrase(e.target.value)}
                  placeholder={t("keychain.genPassPlaceholder")}
                  className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setGenOpen(false)}
                className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={genBusy || !genName.trim()}
                className="rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {genBusy ? t("keychain.generating") : t("keychain.genBtn")}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Import Key Modal */}
      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
          <form
            onSubmit={handleImportSubmit}
            className="liquid-glass-modal w-full max-w-lg rounded-3xl p-5"
          >
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h2 className="text-sm font-bold text-ink">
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
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("keychain.keyNameReq")}
                  </label>
                  <input
                    type="text"
                    value={impName}
                    onChange={(e) => setImpName(e.target.value)}
                    placeholder="legacy-rsa"
                    className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("keychain.algorithm")}
                  </label>
                  <select
                    value={impType}
                    onChange={(e) => setImpType(e.target.value as SshKeyType)}
                    className="w-full rounded-xl border border-line bg-surface-muted px-2.5 py-2 text-xs text-ink outline-none focus:border-brand"
                  >
                    <option value="ed25519">Ed25519</option>
                    <option value="rsa">RSA</option>
                    <option value="ecdsa">ECDSA</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-secondary">
                  {t("keychain.privKeyLabel")}
                </label>
                <textarea
                  rows={5}
                  value={impPriv}
                  onChange={(e) => setImpPriv(e.target.value)}
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  className="w-full rounded-xl border border-line bg-surface-muted p-2.5 font-mono text-[11px] text-ink outline-none focus:border-brand"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-secondary">
                  {t("keychain.pubKeyLabel")}
                </label>
                <input
                  type="text"
                  value={impPub}
                  onChange={(e) => setImpPub(e.target.value)}
                  placeholder="ssh-ed25519 AAAA... user@host"
                  className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 font-mono text-xs text-ink outline-none focus:border-brand"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("keychain.passOptShort")}
                  </label>
                  <input
                    type="password"
                    value={impPass}
                    onChange={(e) => setImpPass(e.target.value)}
                    className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("keychain.certOptShort")}
                  </label>
                  <input
                    type="text"
                    value={impCert}
                    onChange={(e) => setImpCert(e.target.value)}
                    className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 font-mono text-xs text-ink outline-none focus:border-brand"
                  />
                </div>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={impBusy || !impName.trim() || !impPriv.trim()}
                className="flex items-center gap-1 rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>
                  {impBusy ? t("common.saving") : t("keychain.saveKeyBtn")}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Deploy Public Key (ssh-copy-id) Modal */}
      {deployKey && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
          <form
            onSubmit={handleDeploySubmit}
            className="liquid-glass-modal w-full max-w-md rounded-3xl p-5"
          >
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h2 className="text-sm font-bold text-ink">
                {t("keychain.deployModalTitle")}
              </h2>
              <button
                type="button"
                onClick={() => setDeployKey(null)}
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-3 text-xs text-ink-secondary">
              {t("keychain.deployDesc", { name: deployKey.name })}
            </p>
            <div className="mt-3">
              <label className="mb-1 block text-xs font-medium text-ink-secondary">
                {t("keychain.targetHost")}
              </label>
              <select
                value={deployHostId}
                onChange={(e) => setDeployHostId(e.target.value)}
                className="w-full rounded-xl border border-line bg-surface-muted px-2.5 py-2 text-xs text-ink outline-none focus:border-brand"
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
                className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={deployBusy || !deployHostId}
                className="rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {deployBusy ? t("keychain.deploying") : t("keychain.deploy")}
              </button>
            </div>
          </form>
        </div>
      )}
      <ConfirmDialog
        open={Boolean(pendingDeleteKey)}
        title={t("confirm.deleteKeyTitle")}
        message={t("confirm.deleteKeyMessage", {
          name: pendingDeleteKey?.name ?? "",
        })}
        confirmLabel={t("common.delete")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        loading={deletingKey}
        onConfirm={handleConfirmDeleteKey}
        onCancel={() => {
          if (!deletingKey) setPendingDeleteKey(null);
        }}
      />
    </div>
  );
};
