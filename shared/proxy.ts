import type { AppSettings } from './types';

export type ProxyType = 'http' | 'https' | 'socks5' | 'socks4';

export function buildProxyUrl(input: {
  proxyEnabled?: boolean;
  proxyType?: string;
  proxyHost?: string;
  proxyPort?: string | number;
  proxyUser?: string;
  proxyPass?: string;
}): string {
  if (input.proxyEnabled === false) return '';
  const host = String(input.proxyHost || '').trim();
  const port = Number(input.proxyPort);
  if (!host || !Number.isFinite(port) || port <= 0) return '';
  let type = String(input.proxyType || 'http').toLowerCase();
  if (type === 'socks') type = 'socks5';
  if (!['http', 'https', 'socks5', 'socks4'].includes(type)) type = 'http';
  const auth = input.proxyUser
    ? `${encodeURIComponent(String(input.proxyUser))}:${encodeURIComponent(String(input.proxyPass || ''))}@`
    : '';
  return `${type}://${auth}${host}:${port}`;
}

export function parseProxyUrl(url: string): {
  proxyType: ProxyType;
  proxyHost: string;
  proxyPort: string;
  proxyUser: string;
  proxyPass: string;
} {
  const empty = {
    proxyType: 'http' as ProxyType,
    proxyHost: '',
    proxyPort: '',
    proxyUser: '',
    proxyPass: '',
  };
  const raw = String(url || '').trim();
  if (!raw) return empty;
  try {
    const u = new URL(raw.includes('://') ? raw : `http://${raw}`);
    const type = u.protocol.replace(':', '').toLowerCase();
    return {
      proxyType:
        type === 'socks5' || type === 'socks4' || type === 'https' ? (type as ProxyType) : 'http',
      proxyHost: u.hostname,
      proxyPort: u.port || '',
      proxyUser: decodeURIComponent(u.username || ''),
      proxyPass: decodeURIComponent(u.password || ''),
    };
  } catch {
    return empty;
  }
}

/** Compose AppSettings.httpProxy from structured fields (legacy string wins if no host). */
export function effectiveHttpProxy(settings: Partial<AppSettings>): string {
  const structured = buildProxyUrl({
    proxyEnabled: true,
    proxyType: settings.proxyType,
    proxyHost: settings.proxyHost,
    proxyPort: settings.proxyPort,
    proxyUser: settings.proxyUser,
    proxyPass: settings.proxyPass,
  });
  return structured || String(settings.httpProxy || '').trim();
}

/** Split the per-domain bypass setting into clean lowercase patterns. */
export function parseBypassDomains(raw: unknown): string[] {
  return String(raw ?? '')
    .split(/[\s,;，；]+/)
    .map((item) => item.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    .filter(Boolean);
}

/** Match hostname against bypass patterns: example.com, .example.com, *.example.com, localhost. */
export function hostMatchesBypass(hostname: string, patterns: string[]): boolean {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  for (const raw of patterns) {
    const pattern = raw.toLowerCase().replace(/^\*\./, '.').replace(/^\.+/, '');
    if (!pattern) continue;
    if (pattern === '*') return true;
    if (host === pattern || host.endsWith(`.${pattern}`)) return true;
  }
  return false;
}

/** True when the target URL should connect directly instead of through the configured proxy. */
export function shouldBypassProxy(url: string, bypassRaw: unknown): boolean {
  const patterns = parseBypassDomains(bypassRaw);
  if (patterns.length === 0) return false;
  try {
    const parsed = new URL(url);
    return hostMatchesBypass(parsed.hostname, patterns);
  } catch {
    return false;
  }
}

/** Effective proxy for a single URL: empty string means connect directly. */
export function proxyForUrl(url: string, proxyUrl: string, bypassRaw: unknown): string {
  const proxy = String(proxyUrl || '').trim();
  if (!proxy) return '';
  if (shouldBypassProxy(url, bypassRaw)) return '';
  return proxy;
}

/** Chromium proxyBypassRules string: keep existing loopback override plus per-domain bypass. */
export function buildProxyBypassRules(bypassRaw: unknown): string {
  const patterns = parseBypassDomains(bypassRaw);
  const rules = ['<-loopback>'];
  for (const pattern of patterns) {
    if (pattern === '*') {
      rules.push('*');
    } else if (pattern.includes('*')) {
      rules.push(pattern);
    } else {
      rules.push(pattern, `*.${pattern}`);
    }
  }
  return rules.join(';');
}
