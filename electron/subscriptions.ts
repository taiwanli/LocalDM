/**
 * RSS / Atom feed subscriptions: persistent store, periodic polling, keyword filtering,
 * dedupe by feed item id and automatic task creation.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FeedCheckResult, SubscriptionFeed } from '../shared/ipc';
import type { MediaQuality, TaskPriority } from '../shared/types';
import {
  feedItemKey,
  itemDownloadUrl,
  matchFeedItem,
  parseFeed,
  validateFeedRegex,
} from '../shared/rss';

interface StoredFeed extends SubscriptionFeed {
  seenIds: string[];
}

interface SubscriptionFile {
  version: number;
  feeds: StoredFeed[];
}

export interface SubscriptionTaskOptions {
  title?: string;
  mediaQuality?: MediaQuality;
  saveDir?: string;
  priority?: TaskPriority;
}

export interface SubscriptionDeps {
  fetchText: (url: string, timeoutMs?: number) => Promise<string>;
  addTask: (url: string, options: SubscriptionTaskOptions) => Promise<unknown>;
  onUpdated?: (feeds: SubscriptionFeed[]) => void;
  now?: () => number;
}

const MAX_SEEN = 800;
const MAX_NEW_PER_CHECK = 20;
const DEFAULT_INTERVAL_MIN = 60;

function clampInterval(value: unknown): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return DEFAULT_INTERVAL_MIN;
  return Math.min(1440, Math.max(5, n));
}

function toPublicFeed(feed: StoredFeed): SubscriptionFeed {
  const { seenIds, ...rest } = feed;
  return { ...rest, seenCount: seenIds.length };
}

function isHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export class SubscriptionManager {
  private feeds: StoredFeed[] = [];
  private checking = false;

  constructor(
    private readonly filePath: string,
    private readonly deps: SubscriptionDeps,
  ) {
    this.load();
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const data = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<SubscriptionFile>;
      if (!data || !Array.isArray(data.feeds)) return;
      this.feeds = data.feeds
        .filter((feed): feed is StoredFeed => Boolean(feed) && typeof feed.url === 'string' && isHttpUrl(feed.url))
        .map((feed) => ({
          id: typeof feed.id === 'string' && feed.id ? feed.id : this.newId(),
          name: typeof feed.name === 'string' ? feed.name : '',
          url: feed.url,
          enabled: feed.enabled !== false,
          intervalMinutes: clampInterval(feed.intervalMinutes),
          includeKeywords: typeof feed.includeKeywords === 'string' ? feed.includeKeywords : '',
          excludeKeywords: typeof feed.excludeKeywords === 'string' ? feed.excludeKeywords : '',
          useRegex: Boolean(feed.useRegex),
          autoDownload: feed.autoDownload !== false,
          downloadMode: feed.downloadMode === 'link' ? 'link' : 'enclosure',
          saveDir: typeof feed.saveDir === 'string' && feed.saveDir ? feed.saveDir : undefined,
          priority: typeof feed.priority === 'number' ? (feed.priority as TaskPriority) : undefined,
          lastCheckedAt: typeof feed.lastCheckedAt === 'string' ? feed.lastCheckedAt : undefined,
          lastError: typeof feed.lastError === 'string' ? feed.lastError : undefined,
          lastFound: typeof feed.lastFound === 'number' ? feed.lastFound : undefined,
          seenIds: Array.isArray(feed.seenIds) ? feed.seenIds.filter((x) => typeof x === 'string').slice(-MAX_SEEN) : [],
        }));
    } catch {
      this.feeds = [];
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const payload: SubscriptionFile = { version: 1, feeds: this.feeds };
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      /* store persistence is best effort */
    }
  }

  private newId(): string {
    return `sub-${crypto.randomBytes(4).toString('hex')}`;
  }

  private emit(): void {
    this.deps.onUpdated?.(this.list());
  }

  list(): SubscriptionFeed[] {
    return this.feeds.map(toPublicFeed);
  }

  /** Create or update a feed. Throws on invalid URL / regex. */
  save(input: Partial<SubscriptionFeed> & { url: string }): SubscriptionFeed[] {
    const url = String(input.url || '').trim();
    if (!isHttpUrl(url)) throw new Error('[RSS] 订阅地址必须是 http 或 https 链接');
    if (input.useRegex) {
      const includeError = validateFeedRegex(input.includeKeywords);
      if (includeError) throw new Error(`[RSS] 包含正则无效：${includeError}`);
      const excludeError = validateFeedRegex(input.excludeKeywords);
      if (excludeError) throw new Error(`[RSS] 排除正则无效：${excludeError}`);
    }
    const existing = input.id ? this.feeds.find((feed) => feed.id === input.id) : undefined;
    let fallbackName = url;
    try {
      fallbackName = new URL(url).hostname;
    } catch {
      /* keep url */
    }
    const next: StoredFeed = {
      id: existing?.id || this.newId(),
      name: String(input.name || '').trim() || fallbackName,
      url,
      enabled: input.enabled !== false,
      intervalMinutes: clampInterval(input.intervalMinutes),
      includeKeywords: String(input.includeKeywords ?? ''),
      excludeKeywords: String(input.excludeKeywords ?? ''),
      useRegex: Boolean(input.useRegex),
      autoDownload: input.autoDownload !== false,
      downloadMode: input.downloadMode === 'link' ? 'link' : 'enclosure',
      saveDir: typeof input.saveDir === 'string' && input.saveDir.trim() ? input.saveDir.trim() : undefined,
      priority: typeof input.priority === 'number' ? (input.priority as TaskPriority) : undefined,
      lastCheckedAt: existing?.lastCheckedAt,
      lastError: existing?.lastError,
      lastFound: existing?.lastFound,
      seenIds: existing?.seenIds || [],
    };
    if (existing) {
      this.feeds = this.feeds.map((feed) => (feed.id === existing.id ? next : feed));
    } else {
      this.feeds.push(next);
    }
    this.persist();
    this.emit();
    return this.list();
  }

  remove(id: string): SubscriptionFeed[] {
    this.feeds = this.feeds.filter((feed) => feed.id !== id);
    this.persist();
    this.emit();
    return this.list();
  }

  private async checkOne(feed: StoredFeed): Promise<FeedCheckResult> {
    const result: FeedCheckResult = { feedId: feed.id, added: 0, matched: 0 };
    try {
      const xml = await this.deps.fetchText(feed.url, 20_000);
      const parsed = parseFeed(xml);
      if (!feed.name) feed.name = parsed.title || feed.name;
      const seen = new Set(feed.seenIds);
      let added = 0;
      let matched = 0;
      for (const item of parsed.items) {
        const key = feedItemKey(item);
        if (!key || seen.has(key)) continue;
        // Cap the number of newly processed items per poll to avoid floods.
        if (seen.size >= feed.seenIds.length + MAX_NEW_PER_CHECK) break;
        seen.add(key);
        if (!matchFeedItem(item, feed)) continue;
        matched += 1;
        const url = itemDownloadUrl(item, feed.downloadMode);
        if (feed.autoDownload && /^(https?:\/\/|magnet:\?)/i.test(url) && added < MAX_NEW_PER_CHECK) {
          try {
            await this.deps.addTask(url, {
              title: item.title,
              saveDir: feed.saveDir,
              priority: feed.priority,
            });
            added += 1;
          } catch (error: unknown) {
            result.error = error instanceof Error ? error.message : String(error);
          }
        }
      }
      feed.seenIds = [...seen].slice(-MAX_SEEN);
      feed.lastCheckedAt = new Date(this.now()).toISOString();
      feed.lastError = result.error;
      feed.lastFound = matched;
      result.added = added;
      result.matched = matched;
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      feed.lastCheckedAt = new Date(this.now()).toISOString();
      feed.lastError = message;
      result.error = message;
    }
    return result;
  }

  /** Check one feed by id, or all enabled feeds when id is omitted. */
  async check(id?: string): Promise<FeedCheckResult[]> {
    if (this.checking) return [];
    this.checking = true;
    const results: FeedCheckResult[] = [];
    try {
      const targets = id
        ? this.feeds.filter((feed) => feed.id === id)
        : this.feeds.filter((feed) => feed.enabled);
      for (const feed of targets) {
        results.push(await this.checkOne(feed));
      }
      this.persist();
      this.emit();
    } finally {
      this.checking = false;
    }
    return results;
  }

  /** Poll due feeds; called periodically by the main process. */
  async tick(): Promise<void> {
    if (this.checking) return;
    if (this.feeds.every((feed) => !feed.enabled)) return;
    const now = this.now();
    try {
      for (const feed of this.feeds) {
        if (!feed.enabled || this.checking) continue;
        const last = feed.lastCheckedAt ? Date.parse(feed.lastCheckedAt) : 0;
        const due = !last || now - last >= feed.intervalMinutes * 60_000;
        if (due) await this.check(feed.id);
      }
    } catch {
      /* polling errors are recorded on the feed itself */
    }
  }
}

/** Fetch a feed body as text with a timeout. Uses plain fetch (Node 22). */
export async function fetchFeedText(url: string, timeoutMs = 20_000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'LocalDM-Feed/1.2',
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
      },
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`[RSS] 订阅源 HTTP ${res.status}`);
    const text = await res.text();
    if (text.length > 5 * 1024 * 1024) throw new Error('[RSS] 订阅源内容过大');
    return text;
  } finally {
    clearTimeout(timer);
  }
}

