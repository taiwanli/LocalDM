/**
 * Retry classification shared by main-process engines and tests.
 * Errors that will never succeed on retry (missing tool, disk full, bad URL, 404…) fail fast.
 */

const NON_RETRYABLE_PATTERNS: RegExp[] = [
  /\[DiskSpace\]/,
  /磁盘空间不足/i,
  /ENOSPC/i,
  /yt-dlp\s+not\s+found/i,
  /ffmpeg\s+not\s+found/i,
  /未找到\s*aria2c/i,
  /aria2c[^\n]*未找到/i,
  /BT\/磁力未启用/i,
  /url rejected/i,
  /invalid source/i,
  /invalid url/i,
  /unsupported/i,
  /AES encrypted HLS not supported/i,
  /empty media playlist/i,
  /no HLS variants/i,
  /HTTP\s+(400|401|404|410|451)\b/i,
  /HTTP Error\s+(400|401|404|410|451)\b/i,
  /\bstatus=(400|401|404|410|451)\b/i,
  /\bstatus code\s+(400|401|404|410|451)\b/i,
  /\bEACCES\b/,
  /\bEPERM\b/,
];

/** True when the failure is likely transient and worth an automatic retry. */
export function isRetryableError(error?: string | null): boolean {
  const message = String(error || '');
  if (!message.trim()) return true;
  return !NON_RETRYABLE_PATTERNS.some((pattern) => pattern.test(message));
}

/** Exponential backoff: base, 2x base, 4x base … capped at maxMs. */
export function retryDelayForAttempt(baseMs: number, attempt: number, maxMs = 5 * 60 * 1000): number {
  const base = Math.max(0, Math.floor(baseMs));
  const n = Math.max(1, Math.floor(attempt));
  const raw = base * 2 ** (n - 1);
  return Math.min(Math.max(0, Math.floor(maxMs)), raw);
}