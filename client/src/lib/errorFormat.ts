import { getActiveStoreLanguage } from "../i18n/core.ts";

export interface SanitizeUserErrorOptions {
  fallback?: string;
  lang?: "en" | "zh";
}

const INTERNAL_PREFIX_RE =
  /^(?:(?:sync|http(?:\s+request)?|storage|database|db|sqlite|ssh|sftp|tunnel|mosh|cryptographic|crypto|network|request|server|auth|vault|updater|internal|io|plugin|tauri)\s*(?:error|failed)?\s*[:：]\s*)+/i;

const GENERIC_ERROR_PREFIX_RE = /^error\s*[:：]\s*/i;

const TECHNICAL_PATTERNS: Array<{
  re: RegExp;
  zh: string;
  en: string;
}> = [
  {
    re: /timed?\s*out|deadline exceeded|etimedout|timeout/i,
    zh: "请求超时，请稍后重试",
    en: "Request timed out. Please try again.",
  },
  {
    re: /connection refused|econnrefused|connection reset|broken pipe|eof\b|unexpected eof|tcp connect error|os error 111|os error 104|os error 10061|os error 10054/i,
    zh: "服务器拒绝连接或已断开",
    en: "Server refused or closed the connection.",
  },
  {
    re: /failed to fetch|network\s*error|enotfound|dns|name or service not known|no such host|network is unreachable|unreachable|offline|err_network|err_connection/i,
    zh: "无法连接到服务器，请检查网络",
    en: "Unable to reach server. Check your network.",
  },
  {
    re: /tls|ssl|certificate|x509|handshake failure|rustls|webpki/i,
    zh: "安全连接建立失败，请检查证书配置",
    en: "Secure connection failed. Check TLS settings.",
  },
  {
    re: /\b401\b|unauthorized|invalid token|token expired|session revoked|session expired|not authenticated|re-?login|re-?auth|jwt/i,
    zh: "身份验证失败或登录已过期",
    en: "Authentication failed or session expired.",
  },
  {
    re: /\b403\b|forbidden|permission denied|access denied|eacces|eperm|os error 13/i,
    zh: "没有访问权限",
    en: "Permission denied.",
  },
  {
    re: /\b404\b|not found|no such file or directory|enoent|os error 2/i,
    zh: "未找到目标资源",
    en: "Requested resource not found.",
  },
  {
    re: /\b409\b|conflict|already exists|duplicate/i,
    zh: "数据已存在或发生冲突",
    en: "Item already exists or conflicted.",
  },
  {
    re: /\b429\b|too many requests|rate limit/i,
    zh: "操作过于频繁，请稍后重试",
    en: "Too many requests. Please wait and try again.",
  },
  {
    re: /\b50[0-9]\b|\b51[0-9]\b|internal server error|bad gateway|service unavailable|gateway timeout|error decoding response body|empty http|invalid json|unexpected token|json\.parse|serde_json|malformed response/i,
    zh: "服务端响应异常，请稍后重试",
    en: "Server returned an invalid response.",
  },
  {
    re: /decrypt|aead|cipher|wrong password|invalid master password|incorrect password|argon2|aes-gcm|mac mismatch/i,
    zh: "密码不正确或数据解密失败",
    en: "Incorrect password or decryption failed.",
  },
  {
    re: /host key|ssh|kex|key exchange|publickey|channel closed|russh|auth(?:entication)? failed/i,
    zh: "SSH 连接或认证失败",
    en: "SSH connection or authentication failed.",
  },
];

function extractRawMessage(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw instanceof Error) return raw.message || "";
  if (raw && typeof raw === "object") {
    const rec = raw as { message?: unknown; error?: unknown };
    if (typeof rec.message === "string") return rec.message;
    if (typeof rec.error === "string") return rec.error;
  }
  return "";
}

function stripStackAndNoise(input: string): string {
  // Keep only the first meaningful line before stack traces or rust backtraces.
  const firstLine = input
    .split(/\r?\n|\s+at\s+\S+\s*\(|\s+Caused by:|\s+stack backtrace:/i)[0]
    .trim();

  let cleaned = firstLine;
  // Iteratively strip nested technical prefixes like "Sync error: HTTP request error: ..."
  for (let i = 0; i < 4; i++) {
    const next = cleaned
      .replace(INTERNAL_PREFIX_RE, "")
      .replace(GENERIC_ERROR_PREFIX_RE, "")
      .trim();
    if (next === cleaned) break;
    cleaned = next;
  }

  return cleaned;
}

function looksLikeRawTechnicalDump(text: string): boolean {
  if (!text) return true;
  if (/^\s*[\[{]/.test(text) || /"\s*:\s*/.test(text)) return true;
  if (/https?:\/\//i.test(text)) return true;
  if (/\b(?:os error|errno|status code|stacktrace|traceback|panic|nullptr|0x[0-9a-f]{4,})\b/i.test(text)) {
    return true;
  }
  if (/::/.test(text) || /\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/[a-z0-9_.-]+/i.test(text)) {
    return true;
  }
  return false;
}

export function sanitizeUserError(
  raw: unknown,
  options?: SanitizeUserErrorOptions
): string {
  const lang = options?.lang ?? getActiveStoreLanguage();
  const defaultFallback =
    lang === "zh" ? "操作失败，请稍后重试" : "Operation failed. Please try again.";
  const fallback = options?.fallback?.trim() || defaultFallback;

  const rawText = extractRawMessage(raw).trim();
  if (!rawText) return fallback;

  const stripped = stripStackAndNoise(rawText);
  const candidateForMatch = `${stripped} ${rawText.slice(0, 260)}`;

  for (const pattern of TECHNICAL_PATTERNS) {
    if (pattern.re.test(candidateForMatch)) {
      return lang === "zh" ? pattern.zh : pattern.en;
    }
  }

  // Sanitize remaining plain message: remove URLs, raw status codes, errno tags, JSON braces.
  let safe = stripped
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\((?:os error|errno|code|status)\s*[:=]?\s*\d+\)/gi, "")
    .replace(/\bHTTP\s+\d{3}(?:\s+[A-Z ]+)?\b/gi, "")
    .replace(/[{}\[\]<>]/g, "")
    .replace(/\s+/g, " ")
    .replace(/[:;,\-–—]+\s*$/, "")
    .trim();

  if (!safe || looksLikeRawTechnicalDump(safe)) {
    return fallback;
  }

  if (safe.length > 90) {
    safe = `${safe.slice(0, 87).trim()}...`;
  }
  return safe;
}
