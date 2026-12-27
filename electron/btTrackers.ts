/** BitTorrent tracker subscription parsing, caching and merging helpers. */

export const TRACKER_CACHE_FILE = 'tracker-subscription.json';

export interface TrackerCache {
  url: string;
  updatedAt: string;
  trackers: string[];
}

const ALLOWED_TRACKER_PROTOCOLS = new Set(['udp:', 'http:', 'https:', 'ws:', 'wss:']);

export function normalizeTrackerUrl(raw: string): string | null {
  const value = String(raw || '').trim();
  if (!value || value.length > 500) return null;
  if (/[\s"'<>]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (!ALLOWED_TRACKER_PROTOCOLS.has(url.protocol)) return null;
    return value;
  } catch {
    return null;
  }
}

function collect(value: unknown, out: string[], depth = 0): void {
  if (depth > 4 || out.length >= 500) return;
  if (typeof value === 'string') {
    const normalized = normalizeTrackerUrl(value);
    if (normalized) out.push(normalized);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collect(item, out, depth + 1);
    return;
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    for (const key of ['url', 'announce', 'tracker']) {
      if (typeof obj[key] === 'string') collect(obj[key], out, depth + 1);
    }
    if (Array.isArray(obj.trackers)) collect(obj.trackers, out, depth + 1);
  }
}

/** Parse plain text (one per line), JSON arrays, or ngosang-style tracker JSON. */
export function parseTrackerSubscription(text: string): string[] {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const out: string[] = [];
  if (raw.startsWith('[') || raw.startsWith('{')) {
    try {
      collect(JSON.parse(raw), out);
    } catch {
      /* fall through to line parsing */
    }
  }
  if (!out.length) {
    for (const line of raw.split(/\r?\n/)) {
      const cleaned = line.replace(/#.*$/, '').trim();
      if (!cleaned) continue;
      const normalized = normalizeTrackerUrl(cleaned);
      if (normalized) out.push(normalized);
    }
  }
  return Array.from(new Set(out));
}

export async function fetchTrackerSubscription(
  url: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 12000,
): Promise<string[]> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Tracker 订阅地址不是有效 URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Tracker 订阅地址只支持 http/https');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(parsed.toString(), {
      headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': 'LocalDM-BT/1.0' },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Tracker 订阅返回 HTTP ${res.status}`);
    const body = await res.text();
    if (body.length > 2 * 1024 * 1024) throw new Error('Tracker 订阅响应超过 2 MB 上限');
    const trackers = parseTrackerSubscription(body);
    if (!trackers.length) throw new Error('Tracker 订阅未包含有效 tracker');
    return trackers.slice(0, 200);
  } finally {
    clearTimeout(timer);
  }
}

export function mergeTrackerText(manualText: string, subscribed: string[]): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const line of String(manualText || '').split(/\r?\n/)) {
    const normalized = normalizeTrackerUrl(line);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      lines.push(normalized);
    }
  }
  for (const item of subscribed) {
    const normalized = normalizeTrackerUrl(item);
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      lines.push(normalized);
    }
  }
  return lines.join('\n');
}