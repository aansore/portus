import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Check,
  ChevronLeft,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Laptop,
  Plus,
  RefreshCw,
  Search,
  Shield,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  UserX,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { popBackOverlay, pushBackOverlay } from "../lib/mobileBackNav";
import {
  adminCreateUser,
  adminDeleteUser,
  adminDeleteUserDevice,
  adminListUserDevices,
  adminListUsers,
  adminResetUserPassword,
  adminRevokeUserDevice,
  adminUpdateUser,
} from "../lib/tauri";
import { randomBytes } from "../lib/webCrypto";
import { usePortusStore } from "../store/usePortusStore";
import type { AdminUserSummary, SyncDevice } from "../types";
import { ConfirmDialog } from "./ConfirmDialog";

const PASSWORD_ALPHABET =
  "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*-_";

function generateStrongPassword(length = 18): string {
  const bytes = randomBytes(length);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += PASSWORD_ALPHABET[bytes[i] % PASSWORD_ALPHABET.length];
  }
  return out;
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback for plain HTTP contexts where Clipboard API is restricted
    }
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.left = "-9999px";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export const AdminUsersView: React.FC = () => {
  const { t } = useI18n();
  const syncStatus = usePortusStore((s) => s.syncStatus);
  const setActiveSection = usePortusStore((s) => s.setActiveSection);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [users, setUsers] = useState<AdminUserSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [busyUserId, setBusyUserId] = useState<string | null>(null);

  // Add User Modal
  const [addOpen, setAddOpen] = useState(false);
  const [addEmail, setAddEmail] = useState("");
  const [addDisplayName, setAddDisplayName] = useState("");
  const [addRole, setAddRole] = useState<"admin" | "user">("user");
  const [addPassword, setAddPassword] = useState("");
  const [addShowPassword, setAddShowPassword] = useState(true);
  const [addMustChange, setAddMustChange] = useState(true);
  const [addCopied, setAddCopied] = useState(false);
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  // Reset Password Modal
  const [resetTarget, setResetTarget] = useState<AdminUserSummary | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetShowPassword, setResetShowPassword] = useState(true);
  const [resetClearVault, setResetClearVault] = useState(false);
  const [resetMustChange, setResetMustChange] = useState(true);
  const [resetCopied, setResetCopied] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  // Devices Modal
  const [devicesUser, setDevicesUser] = useState<AdminUserSummary | null>(null);
  const [userDevices, setUserDevices] = useState<SyncDevice[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);

  // Delete Confirmation Modal
  const [deleteTarget, setDeleteTarget] = useState<AdminUserSummary | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  // Device Revoke/Delete Confirmation Modal
  const [pendingDeviceAction, setPendingDeviceAction] = useState<{
    action: "revoke" | "delete";
    device: SyncDevice;
  } | null>(null);
  const [deviceActionBusy, setDeviceActionBusy] = useState(false);

  useEffect(() => {
    if (!addOpen) return;
    const id = pushBackOverlay(() => setAddOpen(false));
    return () => popBackOverlay(id);
  }, [addOpen]);

  useEffect(() => {
    if (!resetTarget) return;
    const id = pushBackOverlay(() => setResetTarget(null));
    return () => popBackOverlay(id);
  }, [resetTarget]);

  useEffect(() => {
    if (!devicesUser) return;
    const id = pushBackOverlay(() => setDevicesUser(null));
    return () => popBackOverlay(id);
  }, [devicesUser]);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const list = await adminListUsers();
      setUsers(list);
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("admin.loadUsersFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [pushToast, t]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const stats = useMemo(() => {
    const total = users.length;
    const admins = users.filter((u) => u.role === "admin" && !u.disabled).length;
    const active = users.filter((u) => !u.disabled).length;
    const devices = users.reduce((sum, u) => sum + (u.deviceCount || 0), 0);
    return { total, admins, active, devices };
  }, [users]);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return users;
    return users.filter((u) =>
      `${u.email} ${u.displayName} ${u.role}`.toLowerCase().includes(q)
    );
  }, [users, searchQuery]);

  const openAddModal = () => {
    setAddEmail("");
    setAddDisplayName("");
    setAddRole("user");
    setAddPassword(generateStrongPassword());
    setAddShowPassword(true);
    setAddMustChange(true);
    setAddCopied(false);
    setAddError(null);
    setAddOpen(true);
  };

  const handleAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddError(null);
    if (!addEmail.trim() || !addPassword) {
      setAddError(t("admin.emailPwReq"));
      return;
    }
    if (addPassword.length < 8) {
      setAddError(t("admin.pwMinLen"));
      return;
    }
    setAddBusy(true);
    try {
      const created = await adminCreateUser({
        email: addEmail.trim(),
        displayName: addDisplayName.trim(),
        role: addRole,
        password: addPassword,
        mustChangePassword: addMustChange,
      });
      setUsers((prev) => [...prev, created]);
      setAddOpen(false);
      pushToast({
        kind: "success",
        title: t("admin.userCreated"),
        message: `${created.email} (${created.role})`,
      });
    } catch (err) {
      setAddError(err instanceof Error ? err.message : String(err));
    } finally {
      setAddBusy(false);
    }
  };

  const handleToggleRole = async (user: AdminUserSummary) => {
    const nextRole = user.role === "admin" ? "user" : "admin";
    setBusyUserId(user.id);
    try {
      const updated = await adminUpdateUser(user.id, { role: nextRole });
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      pushToast({
        kind: "success",
        title: t("admin.roleUpdated", { email: user.email }),
        message: t("admin.roleSetTo", { role: updated.role }),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("admin.roleChangeFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyUserId(null);
    }
  };

  const handleToggleDisabled = async (user: AdminUserSummary) => {
    setBusyUserId(user.id);
    try {
      const updated = await adminUpdateUser(user.id, {
        disabled: !user.disabled,
      });
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      pushToast({
        kind: updated.disabled ? "warning" : "success",
        title: updated.disabled
          ? t("admin.acctDisabled")
          : t("admin.acctEnabled"),
        message: updated.disabled
          ? t("admin.acctDisabledMsg", { email: user.email })
          : t("admin.acctEnabledMsg", { email: user.email }),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("admin.acctStatusFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyUserId(null);
    }
  };

  const openResetModal = (user: AdminUserSummary) => {
    setResetTarget(user);
    setResetPassword(generateStrongPassword());
    setResetShowPassword(true);
    setResetClearVault(false);
    setResetMustChange(
      user.email.toLowerCase() !== (syncStatus.email ?? "").toLowerCase()
    );
    setResetCopied(false);
    setResetError(null);
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget) return;
    setResetError(null);
    if (resetPassword.length < 8) {
      setResetError(t("admin.newPwMinLen"));
      return;
    }
    setResetBusy(true);
    try {
      const updated = await adminResetUserPassword(resetTarget.id, {
        password: resetPassword,
        clearVault: resetClearVault,
        mustChangePassword: resetMustChange,
      });
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      setResetTarget(null);
      pushToast({
        kind: "success",
        title: t("admin.pwResetTitle", { email: resetTarget.email }),
        message: resetClearVault
          ? t("admin.pwResetCleared")
          : t("admin.pwResetRevoked"),
      });
    } catch (err) {
      setResetError(err instanceof Error ? err.message : String(err));
    } finally {
      setResetBusy(false);
    }
  };

  const openDevicesModal = async (user: AdminUserSummary) => {
    setDevicesUser(user);
    setUserDevices([]);
    setDevicesLoading(true);
    try {
      const list = await adminListUserDevices(user.id);
      setUserDevices(list);
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("admin.loadDevicesFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDevicesLoading(false);
    }
  };

  const handleRevokeUserDevice = async (deviceId: string) => {
    if (!devicesUser) return;
    try {
      await adminRevokeUserDevice(devicesUser.id, deviceId);
      const list = await adminListUserDevices(devicesUser.id);
      setUserDevices(list);
      const activeCount = list.filter((d) => !d.revoked).length;
      setUsers((prev) =>
        prev.map((u) =>
          u.id === devicesUser.id ? { ...u, deviceCount: activeCount } : u
        )
      );
      pushToast({
        kind: "info",
        title: t("settings.revokeSuccess"),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("settings.revokeFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleDeleteUserDevice = async (deviceId: string) => {
    if (!devicesUser) return;
    try {
      await adminDeleteUserDevice(devicesUser.id, deviceId);
      const list = await adminListUserDevices(devicesUser.id);
      setUserDevices(list);
      const activeCount = list.filter((d) => !d.revoked).length;
      setUsers((prev) =>
        prev.map((u) =>
          u.id === devicesUser.id ? { ...u, deviceCount: activeCount } : u
        )
      );
      pushToast({
        kind: "info",
        title: t("settings.deleteSuccess"),
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("settings.deleteFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      await adminDeleteUser(deleteTarget.id);
      setUsers((prev) => prev.filter((u) => u.id !== deleteTarget.id));
      pushToast({
        kind: "info",
        title: t("admin.userDeleted", { email: deleteTarget.email }),
      });
      setDeleteTarget(null);
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("settings.deleteFailed"),
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleConfirmDeviceAction = async () => {
    if (!pendingDeviceAction) return;
    setDeviceActionBusy(true);
    try {
      if (pendingDeviceAction.action === "revoke") {
        await handleRevokeUserDevice(pendingDeviceAction.device.id);
      } else {
        await handleDeleteUserDevice(pendingDeviceAction.device.id);
      }
      setPendingDeviceAction(null);
    } finally {
      setDeviceActionBusy(false);
    }
  };

  return (
    <div className="mobile-top-safe mobile-bottom-safe h-full overflow-y-auto px-4 sm:px-6 md:py-6">
      <div className="mx-auto max-w-6xl space-y-5">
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

        {/* Header */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-[28px] font-bold leading-tight tracking-tight text-ink md:text-xl">
                {t("admin.pageTitle")}
              </h1>
              <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-brand-text">
                {t("admin.badge")}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-ink-secondary">
              {t("admin.pageSubtitle")}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadUsers()}
              className="liquid-glass-pill flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold text-ink transition hover:opacity-90 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              <span>{t("admin.refresh")}</span>
            </button>
            <button
              type="button"
              onClick={openAddModal}
              className="flex items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-white shadow-card transition hover:bg-brand-hover"
            >
              <UserPlus className="h-3.5 w-3.5" />
              <span>{t("admin.addUser")}</span>
            </button>
          </div>
        </div>

        {/* Stats Cards */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="liquid-glass-card rounded-3xl p-4">
            <div className="flex items-center justify-between text-xs font-medium text-ink-secondary">
              <span>{t("admin.statTotal")}</span>
              <Users className="h-4 w-4 text-brand-text" />
            </div>
            <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-ink">
              {stats.total}
            </div>
          </div>

          <div className="liquid-glass-card rounded-3xl p-4">
            <div className="flex items-center justify-between text-xs font-medium text-ink-secondary">
              <span>{t("admin.statActive")}</span>
              <UserCheck className="h-4 w-4 text-emerald-500" />
            </div>
            <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-ink">
              {stats.active}
            </div>
          </div>

          <div className="liquid-glass-card rounded-3xl p-4">
            <div className="flex items-center justify-between text-xs font-medium text-ink-secondary">
              <span>{t("admin.statAdmins")}</span>
              <ShieldCheck className="h-4 w-4 text-amber-500" />
            </div>
            <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-ink">
              {stats.admins}
            </div>
          </div>

          <div className="liquid-glass-card rounded-3xl p-4">
            <div className="flex items-center justify-between text-xs font-medium text-ink-secondary">
              <span>{t("admin.statDevices")}</span>
              <Laptop className="h-4 w-4 text-indigo-500" />
            </div>
            <div className="mt-2 font-mono text-2xl font-bold tabular-nums text-ink">
              {stats.devices}
            </div>
          </div>
        </div>

        {/* Search */}
        <div className="liquid-glass-card flex max-w-md items-center gap-2.5 rounded-full px-3.5 py-2 focus-within:border-brand">
          <Search
            className="h-4 w-4 shrink-0 text-ink-muted"
            aria-hidden="true"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={t("admin.searchPlaceholder")}
            className="min-w-0 flex-1 bg-transparent text-xs text-ink placeholder-ink-muted outline-none"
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

        {/* Users Table */}
        <div className="liquid-glass-card overflow-x-auto rounded-3xl">
          {loading && users.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-ink-secondary">
              <RefreshCw className="h-4 w-4 animate-spin text-brand-text" />
              <span>{t("admin.loadingUsers")}</span>
            </div>
          ) : filteredUsers.length === 0 ? (
            <div className="py-12 text-center text-xs text-ink-muted">
              {t("admin.noMatch")}
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-line bg-surface-muted/50 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                <tr>
                  <th className="px-4 py-3">{t("admin.colUser")}</th>
                  <th className="px-4 py-3">{t("admin.role")}</th>
                  <th className="px-4 py-3">{t("admin.status")}</th>
                  <th className="px-4 py-3">{t("admin.devices")}</th>
                  <th className="px-4 py-3">{t("admin.colCursor")}</th>
                  <th className="px-4 py-3 text-right">{t("admin.actions")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredUsers.map((user) => {
                  const isSelf =
                    Boolean(syncStatus.email) &&
                    user.email.toLowerCase() === syncStatus.email?.toLowerCase();
                  const rowBusy = busyUserId === user.id;

                  return (
                    <tr
                      key={user.id}
                      className="transition hover:bg-surface-hover"
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-ink">
                            {user.displayName || user.email}
                          </span>
                          {isSelf && (
                            <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[10px] font-semibold text-brand-text">
                              {t("admin.youBadge")}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-ink-secondary">
                          {user.email}
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => void handleToggleRole(user)}
                          title={t("admin.toggleRoleTip")}
                          className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition disabled:opacity-50 ${
                            user.role === "admin"
                              ? "border-amber-500/30 bg-amber-500/12 text-amber-600 hover:bg-amber-500/20 dark:text-amber-300"
                              : "border-line bg-surface-muted text-ink-secondary hover:border-line-strong"
                          }`}
                        >
                          <Shield className="h-3 w-3" />
                          <span>
                            {user.role === "admin"
                              ? t("admin.roleAdmin")
                              : t("admin.roleUser")}
                          </span>
                        </button>
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            disabled={rowBusy}
                            onClick={() => void handleToggleDisabled(user)}
                            title={
                              user.disabled
                                ? t("admin.enableTip")
                                : t("admin.disableTip")
                            }
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition disabled:opacity-50 ${
                              user.disabled
                                ? "border-rose-500/30 bg-rose-500/10 text-rose-600 hover:bg-rose-500/20 dark:text-rose-300"
                                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 dark:text-emerald-300"
                            }`}
                          >
                            {user.disabled ? (
                              <>
                                <UserX className="h-3 w-3" />
                                <span>{t("admin.statusDisabled")}</span>
                              </>
                            ) : (
                              <>
                                <UserCheck className="h-3 w-3" />
                                <span>{t("admin.statusActive")}</span>
                              </>
                            )}
                          </button>
                          {user.mustChangePassword && (
                            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-300">
                              {t("admin.tempPwBadge")}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => void openDevicesModal(user)}
                          className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-muted px-2.5 py-1 font-mono text-[11px] text-ink-secondary transition hover:border-brand/50 hover:text-brand-text"
                        >
                          <Laptop className="h-3 w-3" />
                          <span>{user.deviceCount}</span>
                        </button>
                      </td>

                      <td className="px-4 py-3 font-mono tabular-nums text-ink-secondary">
                        #{user.syncCursor}
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openResetModal(user)}
                            className="flex items-center gap-1 rounded-full border border-line bg-surface-muted px-3 py-1.5 text-[11px] font-semibold text-ink hover:bg-surface-hover"
                            title={t("admin.resetPwTip")}
                          >
                            <KeyRound className="h-3 w-3 text-brand-text" />
                            <span>{t("admin.resetPwShort")}</span>
                          </button>
                          <button
                            type="button"
                            disabled={isSelf}
                            onClick={() => setDeleteTarget(user)}
                            title={
                              isSelf
                                ? t("admin.cannotDeleteSelf")
                                : t("admin.deleteUserTip")
                            }
                            className="rounded-full border border-line bg-surface-muted p-1.5 text-ink-muted transition hover:border-rose-500/40 hover:bg-rose-500/12 hover:text-rose-500 disabled:cursor-not-allowed disabled:opacity-35"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Add User Modal */}
      {addOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
          <form
            onSubmit={handleAddSubmit}
            className="liquid-glass-modal w-full max-w-md rounded-3xl p-5"
          >
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div className="flex items-center gap-2">
                <Plus className="h-4 w-4 text-brand-text" />
                <h2 className="text-sm font-bold text-ink">
                  {t("admin.createModalTitle")}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-secondary">
                  {t("admin.emailReq")}
                </label>
                <input
                  type="email"
                  autoFocus
                  value={addEmail}
                  onChange={(e) => setAddEmail(e.target.value)}
                  placeholder="engineer@example.com"
                  className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("admin.displayName")}
                  </label>
                  <input
                    type="text"
                    value={addDisplayName}
                    onChange={(e) => setAddDisplayName(e.target.value)}
                    placeholder="Alex Ops"
                    className="w-full rounded-xl border border-line bg-surface-muted px-3 py-2 text-xs text-ink outline-none focus:border-brand"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-ink-secondary">
                    {t("admin.role")}
                  </label>
                  <select
                    value={addRole}
                    onChange={(e) =>
                      setAddRole(e.target.value as "admin" | "user")
                    }
                    className="w-full rounded-xl border border-line bg-surface-muted px-2.5 py-2 text-xs text-ink outline-none focus:border-brand"
                  >
                    <option value="user">{t("admin.roleUserOpt")}</option>
                    <option value="admin">{t("admin.roleAdminOpt")}</option>
                  </select>
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-medium text-ink-secondary">
                    {t("admin.initPwReq")}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setAddPassword(generateStrongPassword());
                        setAddCopied(false);
                      }}
                      className="text-[11px] font-semibold text-brand-text hover:underline"
                    >
                      {t("admin.generatePw")}
                    </button>
                    <span className="text-ink-muted">•</span>
                    <button
                      type="button"
                      onClick={async () => {
                        if (await copyTextSafe(addPassword)) {
                          setAddCopied(true);
                          setTimeout(() => setAddCopied(false), 1800);
                        }
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-secondary hover:text-ink"
                    >
                      {addCopied ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-500" />
                          <span>{t("common.copied")}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>{t("common.copy")}</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
                <div className="relative">
                  <input
                    type={addShowPassword ? "text" : "password"}
                    value={addPassword}
                    onChange={(e) => setAddPassword(e.target.value)}
                    placeholder={t("settings.newPwPlaceholder")}
                    className="w-full rounded-xl border border-line bg-surface-muted py-2 pl-3 pr-9 font-mono text-xs text-ink outline-none focus:border-brand"
                  />
                  <button
                    type="button"
                    onClick={() => setAddShowPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink"
                  >
                    {addShowPassword ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-ink-muted">
                  {t("admin.argonHint")}
                </p>
              </div>

              <label className="flex items-center gap-2 text-xs text-ink-secondary">
                <input
                  type="checkbox"
                  checked={addMustChange}
                  onChange={(e) => setAddMustChange(e.target.checked)}
                  className="h-3.5 w-3.5 accent-blue-600"
                />
                <span>{t("admin.mustChangeFirst")}</span>
              </label>

              {addError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
                  {addError}
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={addBusy}
                className="flex items-center gap-1.5 rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {addBusy && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                <span>
                  {addBusy ? t("admin.derivingKeys") : t("admin.createUserBtn")}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reset Password Modal */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
          <form
            onSubmit={handleResetSubmit}
            className="liquid-glass-modal w-full max-w-md rounded-3xl p-5"
          >
            <div className="flex items-center justify-between border-b border-line pb-3">
              <h2 className="text-sm font-bold text-ink">
                {t("admin.resetModalTitle", { email: resetTarget.email })}
              </h2>
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3.5">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-medium text-ink-secondary">
                    {t("admin.newMasterPwReq")}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setResetPassword(generateStrongPassword());
                        setResetCopied(false);
                      }}
                      className="text-[11px] font-semibold text-brand-text hover:underline"
                    >
                      {t("admin.generatePw")}
                    </button>
                    <span className="text-ink-muted">•</span>
                    <button
                      type="button"
                      onClick={async () => {
                        if (await copyTextSafe(resetPassword)) {
                          setResetCopied(true);
                          setTimeout(() => setResetCopied(false), 1800);
                        }
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-secondary hover:text-ink"
                    >
                      {resetCopied ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-500" />
                          <span>{t("common.copied")}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          <span>{t("common.copy")}</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
                <div className="relative">
                  <input
                    type={resetShowPassword ? "text" : "password"}
                    value={resetPassword}
                    onChange={(e) => setResetPassword(e.target.value)}
                    className="w-full rounded-xl border border-line bg-surface-muted py-2 pl-3 pr-9 font-mono text-xs text-ink outline-none focus:border-brand"
                  />
                  <button
                    type="button"
                    onClick={() => setResetShowPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink"
                  >
                    {resetShowPassword ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-ink-secondary">
                <input
                  type="checkbox"
                  checked={resetMustChange}
                  onChange={(e) => setResetMustChange(e.target.checked)}
                  className="h-3.5 w-3.5 accent-blue-600"
                />
                <span>{t("admin.mustChangeNext")}</span>
              </label>

              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
                <label className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
                  <input
                    type="checkbox"
                    checked={resetClearVault}
                    onChange={(e) => setResetClearVault(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 accent-amber-500"
                  />
                  <span>
                    <span className="font-semibold">
                      {t("admin.clearVaultTitle")}
                    </span>
                    <span className="mt-0.5 block text-[11px] opacity-85">
                      {t("admin.clearVaultDesc")}
                    </span>
                  </span>
                </label>
              </div>

              {resetError && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
                  {resetError}
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={resetBusy}
                className="flex items-center gap-1.5 rounded-full bg-brand px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {resetBusy && (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                )}
                <span>
                  {resetBusy ? t("admin.resetting") : t("admin.resetBtn")}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* User Devices Modal */}
      {devicesUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-md dark:bg-black/65">
          <div className="liquid-glass-modal w-full max-w-lg rounded-3xl p-5">
            <div className="flex items-center justify-between border-b border-line pb-3">
              <div>
                <h2 className="text-sm font-bold text-ink">
                  {t("admin.devicesModalTitle", { email: devicesUser.email })}
                </h2>
                <p className="mt-0.5 text-[11px] text-ink-secondary">
                  {t("admin.devicesModalDesc")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDevicesUser(null)}
                className="rounded-lg p-1 text-ink-muted hover:bg-surface-hover hover:text-ink"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 max-h-80 space-y-2 overflow-y-auto">
              {devicesLoading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-ink-secondary">
                  <RefreshCw className="h-4 w-4 animate-spin text-brand-text" />
                  <span>{t("admin.loadingDevices")}</span>
                </div>
              ) : userDevices.length === 0 ? (
                <div className="py-8 text-center text-xs text-ink-muted">
                  {t("admin.noDevices")}
                </div>
              ) : (
                userDevices.map((dev) => (
                  <div
                    key={dev.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface-muted/50 px-3.5 py-2.5 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {dev.platform === "android" || dev.platform === "ios" ? (
                        <Smartphone className="h-4 w-4 shrink-0 text-brand-text" />
                      ) : (
                        <Laptop className="h-4 w-4 shrink-0 text-brand-text" />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-semibold text-ink">
                            {dev.name}
                          </span>
                          {dev.isCurrent && (
                            <span className="rounded-full bg-brand-soft px-2 py-0.5 text-[10px] font-semibold text-brand-text">
                              {t("settings.thisDevice")}
                            </span>
                          )}
                          {dev.revoked && (
                            <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-600 dark:text-rose-300">
                              {t("settings.revoked")}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-ink-muted">
                          {dev.platform} {dev.osVersion} • v{dev.appVersion} •{" "}
                          {new Date(dev.lastSeenAt).toLocaleString()}
                        </div>
                      </div>
                    </div>

                    {!dev.revoked ? (
                      <button
                        type="button"
                        onClick={() =>
                          setPendingDeviceAction({
                            action: "revoke",
                            device: dev,
                          })
                        }
                        className="flex shrink-0 items-center gap-1 rounded-full border border-rose-500/30 bg-rose-500/10 px-3 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-500/20 dark:text-rose-300"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>{t("settings.revoke")}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          setPendingDeviceAction({
                            action: "delete",
                            device: dev,
                          })
                        }
                        className="flex shrink-0 items-center gap-1 rounded-full border border-line-strong bg-surface px-3 py-1 text-[11px] font-semibold text-ink-secondary hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-500"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>{t("common.delete")}</span>
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => setDevicesUser(null)}
                className="rounded-full border border-line bg-surface-muted px-4 py-1.5 text-xs font-semibold text-ink-secondary"
              >
                {t("common.close")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete User Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={t("admin.deleteModalTitle")}
        message={t("admin.deleteModalDesc", {
          email: deleteTarget?.email ?? "",
        })}
        confirmLabel={t("admin.deleteUserBtn")}
        cancelLabel={t("common.cancel")}
        tone="danger"
        loading={deleteBusy}
        onConfirm={handleConfirmDelete}
        onCancel={() => {
          if (!deleteBusy) setDeleteTarget(null);
        }}
      />

      {/* Revoke / Delete User Device Confirmation Dialog */}
      <ConfirmDialog
        open={Boolean(pendingDeviceAction)}
        title={
          pendingDeviceAction?.action === "revoke"
            ? t("confirm.revokeDeviceTitle")
            : t("confirm.deleteDeviceTitle")
        }
        message={
          pendingDeviceAction?.action === "revoke"
            ? t("confirm.revokeDeviceMessage", {
                name: pendingDeviceAction.device.name,
              })
            : t("confirm.deleteDeviceMessage", {
                name: pendingDeviceAction?.device.name ?? "",
              })
        }
        confirmLabel={
          pendingDeviceAction?.action === "revoke"
            ? t("settings.revoke")
            : t("common.delete")
        }
        cancelLabel={t("common.cancel")}
        tone={pendingDeviceAction?.action === "revoke" ? "warning" : "danger"}
        loading={deviceActionBusy}
        onConfirm={handleConfirmDeviceAction}
        onCancel={() => {
          if (!deviceActionBusy) setPendingDeviceAction(null);
        }}
      />
    </div>
  );
};
