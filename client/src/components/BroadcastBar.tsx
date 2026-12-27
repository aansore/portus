import React, { useState } from "react";
import { CheckSquare, Radio, Send, Square, X } from "lucide-react";
import { useI18n } from "../i18n";
import { terminalBroadcastWrite } from "../lib/tauri";
import { usePortusStore } from "../store/usePortusStore";

export const BroadcastBar: React.FC = () => {
  const { t } = useI18n();
  const broadcastEnabled = usePortusStore((s) => s.broadcastEnabled);
  const setBroadcastEnabled = usePortusStore((s) => s.setBroadcastEnabled);
  const broadcastSessionIds = usePortusStore((s) => s.broadcastSessionIds);
  const toggleBroadcastSession = usePortusStore(
    (s) => s.toggleBroadcastSession
  );
  const setBroadcastSessionIds = usePortusStore(
    (s) => s.setBroadcastSessionIds
  );
  const sessions = usePortusStore((s) => s.sessions);
  const pushToast = usePortusStore((s) => s.pushToast);

  const [commandInput, setCommandInput] = useState("");
  const [appendNewline, setAppendNewline] = useState(true);

  if (!broadcastEnabled) return null;

  const sessionList = Object.values(sessions);
  const activeTargets = broadcastSessionIds.filter((id) => Boolean(sessions[id]));

  const handleBroadcastSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commandInput || activeTargets.length === 0) return;
    const data = appendNewline ? `${commandInput}\r` : commandInput;
    try {
      await terminalBroadcastWrite(activeTargets, data);
      setCommandInput("");
    } catch (err) {
      pushToast({
        kind: "error",
        title: t("broadcast.failed"),
        message: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return (
    <div className="border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 backdrop-blur-lg">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-300">
            <Radio className="h-3.5 w-3.5 animate-pulse" />
            {t("broadcast.label", {
              active: activeTargets.length,
              total: sessionList.length,
            })}
          </span>

          <button
            type="button"
            onClick={() =>
              setBroadcastSessionIds(sessionList.map((s) => s.sessionId))
            }
            className="rounded-full border border-amber-500/40 px-2 py-0.5 text-[10px] font-semibold text-amber-700 hover:bg-amber-500/20 dark:text-amber-200"
          >
            {t("common.all")}
          </button>
          <button
            type="button"
            onClick={() => setBroadcastSessionIds([])}
            className="rounded-full border border-amber-500/40 px-2 py-0.5 text-[10px] font-semibold text-amber-700 hover:bg-amber-500/20 dark:text-amber-200"
          >
            {t("common.none")}
          </button>

          {sessionList.map((sess) => {
            const selected = activeTargets.includes(sess.sessionId);
            return (
              <button
                key={sess.sessionId}
                type="button"
                onClick={() => toggleBroadcastSession(sess.sessionId)}
                className={`flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                  selected
                    ? "bg-amber-500/25 text-amber-900 ring-1 ring-amber-500/50 dark:text-amber-100"
                    : "bg-surface text-ink-secondary hover:text-ink"
                }`}
              >
                {selected ? (
                  <CheckSquare className="h-3 w-3 text-amber-600 dark:text-amber-300" />
                ) : (
                  <Square className="h-3 w-3" />
                )}
                <span className="max-w-[120px] truncate">{sess.title}</span>
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setBroadcastEnabled(false)}
          className="rounded-full p-1 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
          title={t("broadcast.exit")}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <form
        onSubmit={handleBroadcastSend}
        className="mt-2 flex items-center gap-2"
      >
        <input
          type="text"
          value={commandInput}
          onChange={(e) => setCommandInput(e.target.value)}
          placeholder={
            activeTargets.length > 0
              ? t("broadcast.placeholder", { count: activeTargets.length })
              : t("broadcast.placeholderEmpty")
          }
          className="flex-1 rounded-xl border border-amber-500/40 bg-surface px-3 py-1.5 font-mono text-xs text-ink placeholder-ink-muted outline-none focus:border-amber-500"
        />
        <label className="hidden items-center gap-1 text-[11px] font-medium text-amber-800 dark:text-amber-200 sm:flex">
          <input
            type="checkbox"
            checked={appendNewline}
            onChange={(e) => setAppendNewline(e.target.checked)}
            className="accent-amber-500"
          />
          {t("broadcast.enter")}
        </label>
        <button
          type="submit"
          disabled={!commandInput || activeTargets.length === 0}
          className="flex items-center gap-1.5 rounded-full bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-50"
        >
          <Send className="h-3.5 w-3.5" />
          <span>{t("broadcast.send")}</span>
        </button>
      </form>
    </div>
  );
};
