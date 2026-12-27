/**
 * Download rules: pure matching/expansion helpers shared by main, preload and UI.
 * Size constraints only match when a size is known at capture time; otherwise the
 * rule is skipped so large-file rules never misfire on unprobed URLs.
 */

import type { Category, TaskPriority } from './types';
import { CATEGORY_LABELS, normalizeTaskPriority } from './types';
import { isAllowedDownloadUrl, sanitizeFilename } from './url';

export type RuleSource = 'manual' | 'browser' | 'clipboard' | 'rss' | 'api' | 'protocol';

export const RULE_SOURCE_LABELS: Record<RuleSource, string> = {
  manual: '手动添加',
  browser: '浏览器接管',
  clipboard: '剪贴板',
  rss: 'RSS 订阅',
  api: 'API / CLI',
  protocol: '系统协议',
};

export interface DownloadRuleMatch {
  domains?: string[];
  extensions?: string[];
  keywords?: string[];
  /** Regular expressions tested (case-insensitive) against "url filename". */
  regex?: string[];
  sources?: RuleSource[];
  minSizeBytes?: number;
  maxSizeBytes?: number;
}

export interface DownloadRuleAction {
  /** Absolute directory, or subdirectory relative to downloadDir. Supports {category} {host} {ext} {date}. */
  saveDir?: string;
  /** Supports {name} {ext} {host} {date} {category}. Extension is kept if {ext} is omitted. */
  filenameTemplate?: string;
  category?: Category;
  priority?: TaskPriority;
  speedLimitBps?: number;
  startPaused?: boolean;
  /** Validated fallback mirror URLs, tried when the primary URL fails (HTTP Range or protocol engine). */
  mirrors?: string[];
}

export interface DownloadRule {
  id: string;
  name: string;
  enabled: boolean;
  match: DownloadRuleMatch;
  action: DownloadRuleAction;
}

export interface RuleQuery {
  url: string;
  filename?: string;
  source?: RuleSource;
  sizeBytes?: number | null;
}

export interface RuleHit {
  id: string;
  at: string;
  ruleId: string;
  ruleName: string;
  url: string;
  filename: string;
  source: string;
  taskId?: string;
}

export interface RuleResolution {
  ruleId?: string;
  ruleName?: string;
  saveDir?: string;
  filename?: string;
  category?: Category;
  priority?: TaskPriority;
  speedLimitBps?: number;
  startPaused?: boolean;
  mirrors?: string[];
}

export interface RulePreviewOptions {
  downloadDir: string;
  now?: Date;
}

const RULE_SOURCES: RuleSource[] = ['manual', 'browser', 'clipboard', 'rss', 'api', 'protocol'];
const CATEGORY_KEYS = Object.keys(CATEGORY_LABELS) as Category[];

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split(/[\r\n,;]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }
  return [];
}

function parseHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function parseExtension(url: string, filename?: string): string {
  const candidates = [filename || ''];
  try {
    const pathname = decodeURIComponent(new URL(url).pathname);
    candidates.push(pathname.split('/').filter(Boolean).pop() || '');
  } catch {
    candidates.push(url.split(/[?#]/)[0].split('/').pop() || '');
  }
  for (const candidate of candidates) {
    const match = /\.([A-Za-z0-9]{1,12})$/.exec(candidate.trim());
    if (match) return match[1].toLowerCase();
  }
  return '';
}

/** Normalize a user-entered domain pattern ("https://*.Example.com/path" -> "*.example.com"). */
export function normalizeDomainPattern(raw: string): string {
  let value = String(raw || '').trim().toLowerCase();
  if (!value) return '';
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  value = value.split(/[/?#]/)[0];
  value = value.replace(/:\d+$/, '').replace(/^\*\./, '*.');
  return value.replace(/^\.+|\.+$/g, '');
}

export function domainMatches(host: string, pattern: string): boolean {
  const h = host.toLowerCase().replace(/\.+$/, '');
  const p = normalizeDomainPattern(pattern);
  if (!h || !p) return false;
  if (p.startsWith('*.')) {
    const suffix = p.slice(2);
    return h.endsWith(`.${suffix}`) && h !== suffix;
  }
  return h === p || h.endsWith(`.${p}`);
}

export function normalizeRule(raw: unknown, index = 0): DownloadRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const input = raw as Record<string, unknown>;
  const matchRaw =
    input.match && typeof input.match === 'object' ? (input.match as Record<string, unknown>) : {};
  const actionRaw =
    input.action && typeof input.action === 'object'
      ? (input.action as Record<string, unknown>)
      : {};
  const domains = stringList(matchRaw.domains).map(normalizeDomainPattern).filter(Boolean);
  const extensions = stringList(matchRaw.extensions)
    .map((item) => item.replace(/^\./, '').toLowerCase())
    .filter((item) => /^[a-z0-9]{1,12}$/.test(item));
  const keywords = stringList(matchRaw.keywords).map((item) => item.toLowerCase());
  const regex: string[] = [];
  for (const pattern of stringList(matchRaw.regex)) {
    if (pattern.length > 200) continue;
    try {
      // Validate by compiling once; matching compiles per query to stay pure.
      new RegExp(pattern, 'i');
      regex.push(pattern);
    } catch {
      /* invalid pattern is ignored */
    }
    if (regex.length >= 20) break;
  }
  const sources = stringList(matchRaw.sources).filter((item): item is RuleSource =>
    (RULE_SOURCES as string[]).includes(item),
  );
  const minSizeBytes =
    Number.isFinite(Number(matchRaw.minSizeBytes)) && Number(matchRaw.minSizeBytes) > 0
      ? Math.floor(Number(matchRaw.minSizeBytes))
      : undefined;
  const maxSizeBytes =
    Number.isFinite(Number(matchRaw.maxSizeBytes)) && Number(matchRaw.maxSizeBytes) > 0
      ? Math.floor(Number(matchRaw.maxSizeBytes))
      : undefined;
  const action: DownloadRuleAction = {};
  if (typeof actionRaw.saveDir === 'string' && actionRaw.saveDir.trim()) {
    action.saveDir = actionRaw.saveDir.trim();
  }
  if (typeof actionRaw.filenameTemplate === 'string' && actionRaw.filenameTemplate.trim()) {
    action.filenameTemplate = actionRaw.filenameTemplate.trim();
  }
  if (typeof actionRaw.category === 'string' && CATEGORY_KEYS.includes(actionRaw.category as Category)) {
    action.category = actionRaw.category as Category;
  }
  if (actionRaw.priority !== undefined) action.priority = normalizeTaskPriority(actionRaw.priority);
  const speed = Number(actionRaw.speedLimitBps);
  if (Number.isFinite(speed) && speed > 0) action.speedLimitBps = Math.floor(speed);
  if (actionRaw.startPaused === true) action.startPaused = true;
  const mirrors = stringList(actionRaw.mirrors).filter((item) => isAllowedDownloadUrl(item));
  if (mirrors.length) action.mirrors = mirrors;

  const id =
    typeof input.id === 'string' && input.id.trim()
      ? input.id.trim().slice(0, 80)
      : `rule-${index + 1}`;
  const name =
    typeof input.name === 'string' && input.name.trim()
      ? input.name.trim().slice(0, 80)
      : `规则 ${index + 1}`;
  const hasMatcher =
    domains.length > 0 || extensions.length > 0 || keywords.length > 0 || regex.length > 0 ||
    sources.length > 0 || minSizeBytes !== undefined || maxSizeBytes !== undefined;
  const hasAction = Object.keys(action).length > 0;
  if (!hasMatcher || !hasAction) return null;
  return {
    id,
    name,
    enabled: input.enabled !== false,
    match: {
      domains,
      extensions,
      keywords,
      ...(regex.length ? { regex } : {}),
      sources,
      minSizeBytes,
      maxSizeBytes,
    },
    action,
  };
}

/** Validate user-entered regex lines; returns human-readable errors (empty = all valid). */
export function validateRuleRegexPatterns(raw: unknown): string[] {
  const errors: string[] = [];
  const patterns = stringList(raw);
  if (patterns.length > 20) errors.push('正则条件最多 20 条');
  patterns.forEach((pattern, index) => {
    if (pattern.length > 200) {
      errors.push(`第 ${index + 1} 条正则超过 200 字符`);
      return;
    }
    try {
      new RegExp(pattern, 'i');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`第 ${index + 1} 条正则无效：${pattern}（${message}）`);
    }
  });
  return errors;
}

export function normalizeRules(raw: unknown): DownloadRule[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { rules?: unknown }).rules)
      ? (raw as { rules: unknown[] }).rules
      : [];
  const out: DownloadRule[] = [];
  const seen = new Set<string>();
  list.forEach((item, index) => {
    const rule = normalizeRule(item, index);
    if (!rule) return;
    let id = rule.id;
    let suffix = 1;
    while (seen.has(id)) id = `${rule.id}-${suffix++}`;
    seen.add(id);
    out.push({ ...rule, id });
  });
  return out;
}

export function ruleMatches(rule: DownloadRule, query: RuleQuery): boolean {
  if (!rule.enabled) return false;
  const host = parseHostname(query.url);
  const ext = parseExtension(query.url, query.filename);
  const haystack = `${query.url} ${query.filename || ''}`.toLowerCase();
  const { match } = rule;
  if (match.domains?.length) {
    if (!host || !match.domains.some((pattern) => domainMatches(host, pattern))) return false;
  }
  if (match.extensions?.length) {
    if (!ext || !match.extensions.includes(ext)) return false;
  }
  if (match.keywords?.length) {
    if (!match.keywords.some((keyword) => haystack.includes(keyword))) return false;
  }
  if (match.regex?.length) {
    const matched = match.regex.some((pattern) => {
      try {
        return new RegExp(pattern, 'i').test(`${query.url} ${query.filename || ''}`);
      } catch {
        return false;
      }
    });
    if (!matched) return false;
  }
  if (match.sources?.length) {
    const source = query.source || 'manual';
    if (!match.sources.includes(source)) return false;
  }
  if (match.minSizeBytes !== undefined || match.maxSizeBytes !== undefined) {
    if (query.sizeBytes === null || query.sizeBytes === undefined || !Number.isFinite(query.sizeBytes)) {
      return false;
    }
    if (match.minSizeBytes !== undefined && query.sizeBytes < match.minSizeBytes) return false;
    if (match.maxSizeBytes !== undefined && query.sizeBytes > match.maxSizeBytes) return false;
  }
  return true;
}

function formatDate(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isAbsolutePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\') || value.startsWith('/');
}

export function expandRuleSaveDir(
  template: string,
  downloadDir: string,
  vars: { category: string; host: string; ext: string; date: string },
): string {
  const expanded = template
    .replace(/\{category\}/gi, vars.category)
    .replace(/\{host\}/gi, vars.host.replace(/[^A-Za-z0-9.-]/g, '_') || 'unknown')
    .replace(/\{ext\}/gi, vars.ext || '')
    .replace(/\{date\}/gi, vars.date)
    .trim();
  if (isAbsolutePath(expanded)) return expanded;
  const sep = downloadDir.includes('\\') && !downloadDir.includes('/') ? '\\' : '/';
  const safeParts = expanded
    .split(/[\\/]+/)
    .filter((part) => part && part !== '.' && part !== '..');
  if (!safeParts.length) return downloadDir;
  return `${downloadDir.replace(/[\\/]+$/, '')}${sep}${safeParts.join(sep)}`;
}

export function renderFilenameTemplate(
  template: string,
  originalFilename: string,
  vars: { host: string; category: string; date: string },
): string {
  const base = sanitizeFilename(originalFilename || 'download.bin');
  const dot = base.lastIndexOf('.');
  const name = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
  let rendered = template
    .replace(/\{name\}/gi, name)
    .replace(/\{ext\}/gi, ext)
    .replace(/\{host\}/gi, vars.host.replace(/[^A-Za-z0-9.-]/g, '_') || 'unknown')
    .replace(/\{category\}/gi, vars.category)
    .replace(/\{date\}/gi, vars.date)
    .trim();
  if (!rendered) return base;
  if (ext && !/\{ext\}/i.test(template) && !/\.[A-Za-z0-9]{1,12}$/.test(rendered)) {
    rendered = `${rendered}.${ext}`;
  }
  return sanitizeFilename(rendered);
}

export function resolveRule(
  rules: DownloadRule[],
  query: RuleQuery,
  options: RulePreviewOptions,
): RuleResolution {
  const rule = rules.find((item) => ruleMatches(item, query));
  if (!rule) return {};
  const now = options.now || new Date();
  const host = parseHostname(query.url);
  const filename = query.filename || '';
  const ext = parseExtension(query.url, filename);
  const category = rule.action.category || 'other';
  const date = formatDate(now);
  const result: RuleResolution = {
    ruleId: rule.id,
    ruleName: rule.name,
  };
  if (rule.action.saveDir) {
    result.saveDir = expandRuleSaveDir(rule.action.saveDir, options.downloadDir, {
      category,
      host,
      ext,
      date,
    });
  }
  if (rule.action.filenameTemplate) {
    result.filename = renderFilenameTemplate(rule.action.filenameTemplate, filename, {
      host,
      category,
      date,
    });
  }
  if (rule.action.category) result.category = rule.action.category;
  if (rule.action.priority !== undefined) result.priority = rule.action.priority;
  if (rule.action.speedLimitBps) result.speedLimitBps = rule.action.speedLimitBps;
  if (rule.action.startPaused) result.startPaused = true;
  if (rule.action.mirrors?.length) result.mirrors = [...rule.action.mirrors];
  return result;
}

/** Lightweight query builder used by the rule preview dialog. */
export function ruleMatchesForPreview(rule: DownloadRule, text: string): boolean {
  const cleaned = text.trim();
  if (!cleaned) return false;
  return ruleMatches(rule, {
    url: cleaned,
    filename: cleaned.split(/[/?#]/).filter(Boolean).pop() || '',
    source: 'manual',
  });
}