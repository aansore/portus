import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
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
  const syncStatus = usePortusStore((s) => s.syncStatus);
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

  const loadUsers = useCallback(async () => {
    setLoading(true);
    try {
      const list = await adminListUsers();
      setUsers(list);
    } catch (err) {
      pushToast({
        kind: "error",
        title: "Failed to load users",
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setLoading(false);
    }
  }, [pushToast]);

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
      setAddError("Email and password are required.");
      return;
    }
    if (addPassword.length < 8) {
      setAddError("Master password must be at least 8 characters.");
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
        title: "User account created",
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
        title: `Updated role for ${user.email}`,
        message: `Role set to ${updated.role}.`,
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: "Failed to change role",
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
        title: updated.disabled ? "Account disabled" : "Account enabled",
        message: updated.disabled
          ? `${user.email} sessions revoked.`
          : `${user.email} can now sign in.`,
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: "Failed to update account status",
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
      setResetError("New password must be at least 8 characters.");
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
        title: `Password reset for ${resetTarget.email}`,
        message: resetClearVault
          ? "Active sessions revoked and encrypted vault data cleared."
          : "All active sessions revoked.",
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
        title: "Failed to load user devices",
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
        title: "Device access revoked",
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: "Revoke failed",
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
        title: "Revoked device deleted",
      });
    } catch (err) {
      pushToast({
        kind: "error",
        title: "Delete failed",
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
        title: `Deleted user ${deleteTarget.email}`,
      });
      setDeleteTarget(null);
    } catch (err) {
      pushToast({
        kind: "error",
        title: "Delete failed",
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-6xl space-y-6">
        {/* Header */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-semibold text-slate-100">
                User Administration
              </h1>
              <span className="rounded-md bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-sky-300">
                Admin
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Provision team accounts, manage roles, revoke devices, and reset
              passwords. Vault contents remain end-to-end encrypted to each
              user&apos;s Master Password.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadUsers()}
              className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#111622] px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-[#1a2234] disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              Refresh
            </button>
            <button
              type="button"
              onClick={openAddModal}
              className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-sky-500"
            >
              <UserPlus className="h-3.5 w-3.5" />
              Add User
            </button>
          </div>
        </div>

        {/* Stats Cards */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Total Users</span>
              <Users className="h-4 w-4 text-sky-400" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-100">
              {stats.total}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Active Accounts</span>
              <UserCheck className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-100">
              {stats.active}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Active Admins</span>
              <ShieldCheck className="h-4 w-4 text-amber-400" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-100">
              {stats.admins}
            </div>
          </div>

          <div className="rounded-xl border border-slate-800/90 bg-[#111622] p-4">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Active Devices</span>
              <Laptop className="h-4 w-4 text-indigo-400" />
            </div>
            <div className="mt-2 font-mono text-2xl font-semibold tabular-nums text-slate-100">
              {stats.devices}
            </div>
          </div>
        </div>

        {/* Search */}
        <div className="relative max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search users by email, name, or role..."
            className="w-full rounded-lg border border-slate-800 bg-[#111622] py-2 pl-9 pr-3 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-sky-500"
          />
        </div>

        {/* Users Table */}
        <div className="overflow-x-auto rounded-xl border border-slate-800/90 bg-[#111622]">
          {loading && users.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
              <RefreshCw className="h-4 w-4 animate-spin text-sky-400" />
              Loading users...
            </div>
          ) : filteredUsers.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-500">
              No matching user accounts found.
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3">User</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Devices</th>
                  <th className="px-4 py-3">Sync Cursor</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredUsers.map((user) => {
                  const isSelf =
                    Boolean(syncStatus.email) &&
                    user.email.toLowerCase() === syncStatus.email?.toLowerCase();
                  const rowBusy = busyUserId === user.id;

                  return (
                    <tr
                      key={user.id}
                      className="transition hover:bg-[#161c2c]/80"
                    >
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-slate-100">
                            {user.displayName || user.email}
                          </span>
                          {isSelf && (
                            <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                              You
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                          {user.email}
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        <button
                          type="button"
                          disabled={rowBusy}
                          onClick={() => void handleToggleRole(user)}
                          title="Click to toggle role (admin / user)"
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition disabled:opacity-50 ${
                            user.role === "admin"
                              ? "border-amber-500/30 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                              : "border-slate-700 bg-[#0b0e14] text-slate-300 hover:border-slate-600"
                          }`}
                        >
                          <Shield className="h-3 w-3" />
                          {user.role === "admin" ? "Admin" : "User"}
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
                                ? "Enable user account"
                                : "Disable user account and revoke all sessions"
                            }
                            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition disabled:opacity-50 ${
                              user.disabled
                                ? "border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
                                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
                            }`}
                          >
                            {user.disabled ? (
                              <>
                                <UserX className="h-3 w-3" />
                                Disabled
                              </>
                            ) : (
                              <>
                                <UserCheck className="h-3 w-3" />
                                Active
                              </>
                            )}
                          </button>
                          {user.mustChangePassword && (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                              Temp Password
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={() => void openDevicesModal(user)}
                          className="inline-flex items-center gap-1.5 rounded-md border border-slate-700/80 bg-[#0b0e14] px-2.5 py-1 font-mono text-[11px] text-slate-300 transition hover:border-sky-500/50 hover:text-sky-300"
                        >
                          <Laptop className="h-3 w-3" />
                          {user.deviceCount}
                        </button>
                      </td>

                      <td className="px-4 py-3 font-mono tabular-nums text-slate-400">
                        #{user.syncCursor}
                      </td>

                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openResetModal(user)}
                            className="flex items-center gap-1 rounded-lg border border-slate-700 bg-[#0b0e14] px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
                            title="Reset master password"
                          >
                            <KeyRound className="h-3 w-3 text-sky-400" />
                            Reset PW
                          </button>
                          <button
                            type="button"
                            disabled={isSelf}
                            onClick={() => setDeleteTarget(user)}
                            title={
                              isSelf
                                ? "Cannot delete your own account"
                                : "Delete user"
                            }
                            className="rounded-lg border border-slate-700 p-1.5 text-slate-400 transition hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-35"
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleAddSubmit}
            className="w-full max-w-md rounded-xl border border-slate-700 bg-[#111622] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center gap-2">
                <Plus className="h-4 w-4 text-sky-400" />
                <h2 className="text-sm font-semibold text-slate-100">
                  Create User Account
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3.5">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  Email *
                </label>
                <input
                  type="email"
                  autoFocus
                  value={addEmail}
                  onChange={(e) => setAddEmail(e.target.value)}
                  placeholder="engineer@example.com"
                  className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Display Name
                  </label>
                  <input
                    type="text"
                    value={addDisplayName}
                    onChange={(e) => setAddDisplayName(e.target.value)}
                    placeholder="Alex Ops"
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-3 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Role
                  </label>
                  <select
                    value={addRole}
                    onChange={(e) =>
                      setAddRole(e.target.value as "admin" | "user")
                    }
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] px-2.5 py-2 text-xs text-slate-100 outline-none focus:border-sky-500"
                  >
                    <option value="user">User (Standard)</option>
                    <option value="admin">Administrator</option>
                  </select>
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-medium text-slate-300">
                    Initial Master Password *
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setAddPassword(generateStrongPassword());
                        setAddCopied(false);
                      }}
                      className="text-[11px] font-medium text-sky-400 hover:underline"
                    >
                      Generate
                    </button>
                    <span className="text-slate-700">•</span>
                    <button
                      type="button"
                      onClick={async () => {
                        if (await copyTextSafe(addPassword)) {
                          setAddCopied(true);
                          setTimeout(() => setAddCopied(false), 1800);
                        }
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                    >
                      {addCopied ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-400" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          Copy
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
                    placeholder="At least 8 characters"
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] py-2 pl-3 pr-9 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                  <button
                    type="button"
                    onClick={() => setAddShowPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                  >
                    {addShowPassword ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  Argon2id verifier &amp; salt are derived locally before upload;
                  zero plaintext password is sent.
                </p>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={addMustChange}
                  onChange={(e) => setAddMustChange(e.target.checked)}
                  className="h-3.5 w-3.5 accent-sky-500"
                />
                Require user to change Master Password on first sign-in
              </label>

              {addError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {addError}
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAddOpen(false)}
                className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={addBusy}
                className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {addBusy && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
                {addBusy ? "Deriving Keys..." : "Create User"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Reset Password Modal */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <form
            onSubmit={handleResetSubmit}
            className="w-full max-w-md rounded-xl border border-slate-700 bg-[#111622] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h2 className="text-sm font-semibold text-slate-100">
                Reset Password — {resetTarget.email}
              </h2>
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3.5">
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-xs font-medium text-slate-300">
                    New Master Password *
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setResetPassword(generateStrongPassword());
                        setResetCopied(false);
                      }}
                      className="text-[11px] font-medium text-sky-400 hover:underline"
                    >
                      Generate
                    </button>
                    <span className="text-slate-700">•</span>
                    <button
                      type="button"
                      onClick={async () => {
                        if (await copyTextSafe(resetPassword)) {
                          setResetCopied(true);
                          setTimeout(() => setResetCopied(false), 1800);
                        }
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-300 hover:text-white"
                    >
                      {resetCopied ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-400" />
                          Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" />
                          Copy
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
                    className="w-full rounded-lg border border-slate-700 bg-[#0b0e14] py-2 pl-3 pr-9 font-mono text-xs text-slate-100 outline-none focus:border-sky-500"
                  />
                  <button
                    type="button"
                    onClick={() => setResetShowPassword((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                  >
                    {resetShowPassword ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={resetMustChange}
                  onChange={(e) => setResetMustChange(e.target.checked)}
                  className="h-3.5 w-3.5 accent-sky-500"
                />
                Require password change on next sign-in
              </label>

              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3">
                <label className="flex items-start gap-2 text-xs text-amber-200">
                  <input
                    type="checkbox"
                    checked={resetClearVault}
                    onChange={(e) => setResetClearVault(e.target.checked)}
                    className="mt-0.5 h-3.5 w-3.5 accent-amber-500"
                  />
                  <span>
                    <span className="font-semibold">
                      Clear user&apos;s E2EE vault data
                    </span>
                    <span className="mt-0.5 block text-[11px] text-amber-300/80">
                      Existing encrypted items on the server were encrypted with
                      the previous master password and cannot be decrypted with
                      the new password. Enable this if the user lost their old
                      password and needs a clean vault.
                    </span>
                  </span>
                </label>
              </div>

              {resetError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {resetError}
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetTarget(null)}
                className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={resetBusy}
                className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
              >
                {resetBusy && (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                )}
                {resetBusy ? "Resetting..." : "Reset Password & Revoke Sessions"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* User Devices Modal */}
      {devicesUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-xl border border-slate-700 bg-[#111622] p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  Authorized Devices — {devicesUser.email}
                </h2>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Revoking a device immediately invalidates its JWT, refresh
                  tokens, and active WebSocket SSH/Sync sessions.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDevicesUser(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 max-h-80 space-y-2 overflow-y-auto">
              {devicesLoading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
                  <RefreshCw className="h-4 w-4 animate-spin text-sky-400" />
                  Loading devices...
                </div>
              ) : userDevices.length === 0 ? (
                <div className="py-8 text-center text-xs text-slate-500">
                  No registered devices for this user.
                </div>
              ) : (
                userDevices.map((dev) => (
                  <div
                    key={dev.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-[#0b0e14] px-3 py-2.5 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      {dev.platform === "android" || dev.platform === "ios" ? (
                        <Smartphone className="h-4 w-4 shrink-0 text-sky-400" />
                      ) : (
                        <Laptop className="h-4 w-4 shrink-0 text-sky-400" />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-medium text-slate-100">
                            {dev.name}
                          </span>
                          {dev.isCurrent && (
                            <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-medium text-sky-300">
                              This Device
                            </span>
                          )}
                          {dev.revoked && (
                            <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
                              Revoked
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                          {dev.platform} {dev.osVersion} • v{dev.appVersion} •{" "}
                          {new Date(dev.lastSeenAt).toLocaleString()}
                        </div>
                      </div>
                    </div>

                    {!dev.revoked ? (
                      <button
                        type="button"
                        onClick={() => void handleRevokeUserDevice(dev.id)}
                        className="flex shrink-0 items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
                      >
                        <Trash2 className="h-3 w-3" />
                        Revoke
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleDeleteUserDevice(dev.id)}
                        className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-200"
                      >
                        <Trash2 className="h-3 w-3" />
                        Delete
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
                className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete User Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-xl border border-slate-700 bg-[#111622] p-5 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-500/15 text-rose-400">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  Delete User Account?
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-slate-400">
                  This permanently deletes{" "}
                  <span className="font-mono font-semibold text-slate-200">
                    {deleteTarget.email}
                  </span>
                  , revokes all active devices, and removes all encrypted sync
                  data on the server. This cannot be undone.
                </p>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-slate-700 px-3.5 py-1.5 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => void handleConfirmDelete()}
                className="flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
              >
                {deleteBusy && (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                )}
                Delete User
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
