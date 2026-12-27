/**
 * Per-site HTTP request headers and URL credential helpers (shared by main + UI).
 *
 * Settings format (JSON object):
 *   { "example.com": { "Referer": "https://example.com/" }, "*.cdn.example.com": { "X-Token": "..." } }
 * Wildcard patterns ("*.example.com") apply to subdomains; exact host entries override them.
 */

export type SiteHeaderMap = Record<string, Record<string, string>>;

const BLOCKED_HEADERS = new Set([
  'host',
  'content-length',
  'connection',
  'transfer-encoding',
  'upgrade',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
]);

const MAX_DOMAINS = 100;
const MAX_HEADERS_PER_DOMAIN = 50;
const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,64}$/;

export function normalizeSitePattern(raw: string): string {
  let value = String(raw || '').trim().toLowerCase();
  if (!value) return '';
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  value = value.split(/[/?#]/)[0];
  // Drop :port for IPv4/hostnames (keep bracketed IPv6 without port handling here).
  const colon = value.lastIndexOf(':');
  if (colon > 0 && value.indexOf(':') === colon) value = value.slice(0, colon);
  const wildcard = value.startsWith('*.');
  if (wildcard) value = value.slice(2);
  if (!value || value.length > 253) return '';
  if (value.includes('*')) return '';
  if (!/^[a-z0-9.-]+$/.test(value) && !/^\[[0-9a-f:]+\]$/.test(value)) return '';
  if (value.startsWith('.') || value.endsWith('.') || value.includes('..')) return '';
  return wildcard ? `*.${value}` : value;
}

/** Parse stored JSON (or an already-parsed object) into a safe header map. Never throws. */
export function parseSiteHeaders(input: unknown): { map: SiteHeaderMap; errors: string[] } {
  const errors: string[] = [];
  const map: SiteHeaderMap = {};
  let raw: unknown = input;
  if (typeof input === 'string') {
    const text = input.trim();
    if (!text) return { map, errors };
    try {
      raw = JSON.parse(text);
    } catch {
      errors.push('站点请求头必须是合法 JSON 对象');
      return { map, errors };
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    if (raw !== undefined && raw !== '') errors.push('站点请求头必须是 JSON 对象');
    return { map, errors };
  }
  const entries = Object.entries(raw as Record<string, unknown>);
  let domains = 0;
  for (const [rawPattern, rawHeaders] of entries) {
    if (domains >= MAX_DOMAINS) {
      errors.push(`站点数量超过上限 ${MAX_DOMAINS}`);
      break;
    }
    const pattern = normalizeSitePattern(rawPattern);
    if (!pattern) {
      errors.push(`无效域名：${rawPattern}`);
      continue;
    }
    if (!rawHeaders || typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) {
      errors.push(`${pattern} 的请求头必须是对象`);
      continue;
    }
    const headers: Record<string, string> = {};
    let count = 0;
    for (const [rawName, rawValue] of Object.entries(rawHeaders as Record<string, unknown>)) {
      if (count >= MAX_HEADERS_PER_DOMAIN) {
        errors.push(`${pattern} 的请求头超过 ${MAX_HEADERS_PER_DOMAIN} 个`);
        break;
      }
      const name = rawName.trim();
      const lower = name.toLowerCase();
      if (!HEADER_NAME_RE.test(name) || BLOCKED_HEADERS.has(lower)) {
        errors.push(`${pattern} 的请求头名称无效或受限：${rawName}`);
        continue;
      }
      if (typeof rawValue !== 'string' && typeof rawValue !== 'number') {
        errors.push(`${pattern} 的请求头 ${name} 值必须是字符串`);
        continue;
      }
      const value = String(rawValue).replace(/[\r\n]+/g, ' ').trim();
      if (!value || value.length > 4096) {
        errors.push(`${pattern} 的请求头 ${name} 值为空或过长`);
        continue;
      }
      headers[name] = value;
      count += 1;
    }
    if (Object.keys(headers).length) map[pattern] = headers;
    domains += 1;
  }
  return { map, errors };
}

export function mergeHeaderRecords(...sets: Array<Record<string, string> | undefined>): Record<string, string> {
  const result: Record<string, string> = {};
  const seen = new Map<string, string>();
  for (const set of sets) {
    if (!set) continue;
    for (const [rawKey, rawValue] of Object.entries(set)) {
      const key = rawKey.trim();
      if (!key) continue;
      const lower = key.toLowerCase();
      const previous = seen.get(lower);
      if (previous !== undefined && previous !== key) delete result[previous];
      seen.set(lower, key);
      result[key] = String(rawValue);
    }
  }
  return result;
}

export function headersForUrl(input: unknown, rawUrl: string): Record<string, string> {
  let host = '';
  try {
    host = new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return {};
  }
  if (!host) return {};
  const { map } = typeof input === 'object' && input && !Array.isArray(input)
    ? { map: input as SiteHeaderMap }
    : parseSiteHeaders(input);
  let wildcardBase = '';
  let wildcardHeaders: Record<string, string> | undefined;
  for (const [pattern, headers] of Object.entries(map)) {
    if (!pattern.startsWith('*.')) continue;
    const base = pattern.slice(2);
    if (host.endsWith(`.${base}`) && base.length > wildcardBase.length) {
      wildcardBase = base;
      wildcardHeaders = headers;
    }
  }
  const exactHeaders = map[host];
  return mergeHeaderRecords(wildcardHeaders, exactHeaders);
}

function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * Strip http(s) URL credentials and convert them to a Basic Authorization header.
 * Non-http(s) URLs (ftp/webdav/sftp) keep credentials for aria2's own credential flags.
 */
export function extractHttpCredentials(rawUrl: string): { url: string; authorization?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { url: rawUrl };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { url: rawUrl };
  if (!parsed.username && !parsed.password) return { url: rawUrl };
  let username = '';
  let password = '';
  try {
    username = decodeURIComponent(parsed.username);
    password = decodeURIComponent(parsed.password);
  } catch {
    username = parsed.username;
    password = parsed.password;
  }
  parsed.username = '';
  parsed.password = '';
  return {
    url: parsed.toString(),
    authorization: `Basic ${base64Utf8(`${username}:${password}`)}`,
  };
}