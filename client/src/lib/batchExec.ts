import type { SnippetExecHostResult } from "../types/index.ts";

export type BatchHostExecStatus =
  | "pending"
  | "running"
  | "success"
  | "failed"
  | "timeout"
  | "cancelled";

export type BatchJobOverallStatus =
  | "running"
  | "success"
  | "partial"
  | "failed"
  | "timeout"
  | "cancelled";

export interface BatchHostExecutionEntry {
  hostId: string;
  hostName: string;
  hostname?: string;
  icon?: string | null;
  status: BatchHostExecStatus;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface BatchExecJob {
  id: string;
  snippetId: string;
  snippetName: string;
  renderedCommand: string;
  variables: Record<string, string>;
  status: BatchJobOverallStatus;
  startedAt: string;
  finishedAt: string | null;
  globalError: string | null;
  hosts: BatchHostExecutionEntry[];
}

const TIMEOUT_ERROR_RE = /timeout|timed out|deadline exceeded/i;

export function extractSnippetVariables(command: string): string[] {
  const matches = command.matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g);
  const set = new Set<string>();
  for (const m of matches) {
    set.add(m[1]);
  }
  return Array.from(set);
}

export function renderSnippetCommand(
  template: string,
  variables: Record<string, string>
): string {
  let out = template;
  for (const [k, v] of Object.entries(variables)) {
    const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`\\{\\{\\s*${escaped}\\s*\\}\\}`, "g"), v);
  }
  return out;
}

export function classifyHostExecResult(res: SnippetExecHostResult): {
  status: "success" | "failed" | "timeout";
  reason: string | null;
} {
  if (res.error && res.error.trim().length > 0) {
    const msg = res.error.trim();
    if (TIMEOUT_ERROR_RE.test(msg)) {
      return { status: "timeout", reason: msg };
    }
    return { status: "failed", reason: msg };
  }
  if (res.exitCode != null && res.exitCode !== 0) {
    const stderrFirst = res.stderr
      .trim()
      .split(/\r?\n/)
      .find(Boolean);
    return {
      status: "failed",
      reason: stderrFirst
        ? `Exit code ${res.exitCode}: ${stderrFirst}`
        : `Exit code ${res.exitCode}`,
    };
  }
  return { status: "success", reason: null };
}

export function deriveBatchJobStatus(
  hosts: BatchHostExecutionEntry[],
  globalError: string | null,
  cancelledByUser = false
): BatchJobOverallStatus {
  if (hosts.some((h) => h.status === "running" || h.status === "pending")) {
    return "running";
  }
  if (hosts.length === 0) {
    if (cancelledByUser) return "cancelled";
    if (globalError) {
      return TIMEOUT_ERROR_RE.test(globalError) ? "timeout" : "failed";
    }
    return "success";
  }

  let successCount = 0;
  let failedCount = 0;
  let timeoutCount = 0;
  let cancelledCount = 0;

  for (const h of hosts) {
    if (h.status === "success") successCount += 1;
    else if (h.status === "timeout") timeoutCount += 1;
    else if (h.status === "cancelled") cancelledCount += 1;
    else failedCount += 1;
  }

  if (successCount === hosts.length) return "success";
  if (cancelledByUser && cancelledCount > 0 && failedCount === 0 && timeoutCount === 0) {
    return "cancelled";
  }
  if (cancelledCount === hosts.length) return "cancelled";
  if (timeoutCount === hosts.length) return "timeout";
  if (successCount > 0) return "partial";
  if (timeoutCount > 0 && failedCount === 0) return "timeout";
  return "failed";
}

export function createInitialBatchJob(params: {
  id: string;
  snippetId: string;
  snippetName: string;
  renderedCommand: string;
  variables: Record<string, string>;
  hosts: Array<{
    id: string;
    name: string;
    hostname?: string;
    icon?: string | null;
  }>;
  nowIso?: string;
}): BatchExecJob {
  const now = params.nowIso ?? new Date().toISOString();
  return {
    id: params.id,
    snippetId: params.snippetId,
    snippetName: params.snippetName,
    renderedCommand: params.renderedCommand,
    variables: { ...params.variables },
    status: "running",
    startedAt: now,
    finishedAt: null,
    globalError: null,
    hosts: params.hosts.map((h) => ({
      hostId: h.id,
      hostName: h.name,
      hostname: h.hostname,
      icon: h.icon ?? null,
      status: "running",
      exitCode: null,
      stdout: "",
      stderr: "",
      error: null,
      startedAt: now,
      finishedAt: null,
    })),
  };
}

export function markBatchHostsRunning(
  job: BatchExecJob,
  targetHostIds: string[],
  nowIso?: string
): BatchExecJob {
  const now = nowIso ?? new Date().toISOString();
  const targetSet = new Set(targetHostIds);
  const hosts = job.hosts.map((h) =>
    targetSet.has(h.hostId)
      ? {
          ...h,
          status: "running" as const,
          exitCode: null,
          stdout: "",
          stderr: "",
          error: null,
          startedAt: now,
          finishedAt: null,
        }
      : h
  );
  return {
    ...job,
    status: "running",
    finishedAt: null,
    globalError: null,
    hosts,
  };
}

export function applyBatchResultsToJob(
  job: BatchExecJob,
  results: SnippetExecHostResult[],
  targetHostIds: string[],
  nowIso?: string
): BatchExecJob {
  const now = nowIso ?? new Date().toISOString();
  const targetSet = new Set(targetHostIds);
  const resultMap = new Map<string, SnippetExecHostResult>();
  for (const res of results) {
    if (res.hostId) {
      resultMap.set(res.hostId, res);
    }
  }

  const hosts = job.hosts.map((entry) => {
    if (!targetSet.has(entry.hostId)) return entry;
    const res = resultMap.get(entry.hostId);
    if (!res) {
      return {
        ...entry,
        status: "failed" as const,
        exitCode: null,
        error: "No result returned for this host",
        finishedAt: now,
      };
    }
    const { status, reason } = classifyHostExecResult(res);
    return {
      ...entry,
      hostName: res.hostName || entry.hostName,
      status,
      exitCode: res.exitCode ?? null,
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
      error: res.error?.trim() || (status === "failed" ? reason : null),
      finishedAt: now,
    };
  });

  return {
    ...job,
    status: deriveBatchJobStatus(hosts, null, false),
    finishedAt: now,
    globalError: null,
    hosts,
  };
}

export function applyBatchErrorToJob(
  job: BatchExecJob,
  errorMessage: string,
  targetHostIds: string[],
  nowIso?: string
): BatchExecJob {
  const now = nowIso ?? new Date().toISOString();
  const targetSet = new Set(targetHostIds);
  const isTimeout = TIMEOUT_ERROR_RE.test(errorMessage);
  const status: BatchHostExecStatus = isTimeout ? "timeout" : "failed";

  const hosts = job.hosts.map((entry) =>
    targetSet.has(entry.hostId)
      ? {
          ...entry,
          status,
          error: errorMessage,
          finishedAt: now,
        }
      : entry
  );

  return {
    ...job,
    status: deriveBatchJobStatus(hosts, errorMessage, false),
    finishedAt: now,
    globalError: errorMessage,
    hosts,
  };
}

export function cancelBatchJob(
  job: BatchExecJob,
  nowIso?: string
): BatchExecJob {
  const now = nowIso ?? new Date().toISOString();
  const hosts = job.hosts.map((entry) =>
    entry.status === "running" || entry.status === "pending"
      ? {
          ...entry,
          status: "cancelled" as const,
          error: "Cancelled by user",
          finishedAt: now,
        }
      : entry
  );
  return {
    ...job,
    status: deriveBatchJobStatus(hosts, null, true),
    finishedAt: now,
    hosts,
  };
}

export function getRetryableHostIds(
  job: BatchExecJob,
  mode: "failed" | "all"
): string[] {
  if (mode === "all") {
    return job.hosts.map((h) => h.hostId);
  }
  return job.hosts
    .filter(
      (h) =>
        h.status === "failed" ||
        h.status === "timeout" ||
        h.status === "cancelled"
    )
    .map((h) => h.hostId);
}

export function formatHostOutputForCopy(entry: BatchHostExecutionEntry): string {
  const parts: string[] = [];
  const codePart = entry.exitCode != null ? ` (exit ${entry.exitCode})` : "";
  parts.push(`=== ${entry.hostName} [${entry.status.toUpperCase()}${codePart}] ===`);
  if (entry.error) {
    parts.push(`[error] ${entry.error}`);
  }
  if (entry.stdout) {
    parts.push(entry.stdout);
  }
  if (entry.stderr) {
    parts.push(`[stderr]\n${entry.stderr}`);
  }
  return parts.join("\n");
}

export function formatAllBatchOutputForCopy(job: BatchExecJob): string {
  const header = `# ${job.snippetName} (${job.status.toUpperCase()})\n$ ${job.renderedCommand}`;
  const body = job.hosts.map(formatHostOutputForCopy).join("\n\n");
  return body ? `${header}\n\n${body}` : header;
}
