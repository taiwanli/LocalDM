/**
 * Dependency-free RSS 2.0 / Atom parser and keyword filter used by feed subscriptions.
 * The parser is intentionally tolerant: real-world feeds often omit optional tags.
 */

export interface FeedItem {
  /** Stable identifier used for dedupe (guid / atom id / link). */
  id: string;
  title: string;
  link: string;
  enclosureUrl?: string;
  pubDate?: string;
}

export interface ParsedFeed {
  title: string;
  items: FeedItem[];
}

export interface FeedFilter {
  includeKeywords?: string;
  excludeKeywords?: string;
  useRegex?: boolean;
}

export type FeedDownloadMode = 'enclosure' | 'link';

function decodeEntities(input: string): string {
  return String(input || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code: string) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, code: string) => {
      const n = Number.parseInt(code, 16);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/&amp;/g, '&')
    .trim();
}

function stripMarkup(input: string): string {
  return decodeEntities(String(input || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function tagContent(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = re.exec(block);
  return match ? decodeEntities(match[1]) : '';
}

function attrValue(tagText: string, attr: string): string {
  const re = new RegExp(`\\b${attr}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i');
  const match = re.exec(tagText);
  if (!match) return '';
  return decodeEntities(match[2] ?? match[3] ?? '');
}

function firstTagWithAttr(block: string, tag: string, attr: string, value: string): string {
  const re = new RegExp(`<${tag}\\b[^>]*>`, 'gi');
  for (const match of block.matchAll(re)) {
    if (attrValue(match[0], attr).toLowerCase() === value.toLowerCase()) {
      const href = attrValue(match[0], 'href');
      if (href) return href;
    }
  }
  return '';
}

function parseRss(xml: string): ParsedFeed {
  const channelTitle = tagContent(xml, 'title');
  const items: FeedItem[] = [];
  const re = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  for (const match of xml.matchAll(re)) {
    const block = match[1];
    const title = stripMarkup(tagContent(block, 'title')) || '(untitled)';
    const link = tagContent(block, 'link');
    const guid = tagContent(block, 'guid');
    const pubDate = tagContent(block, 'pubDate') || tagContent(block, 'dc:date') || undefined;
    const enclosureTag = /<enclosure\b[^>]*>/i.exec(block)?.[0] || '';
    const enclosureUrl = attrValue(enclosureTag, 'url') || undefined;
    const id = guid || link || enclosureUrl || title;
    items.push({ id, title, link: link || enclosureUrl || '', enclosureUrl, pubDate });
  }
  return { title: stripMarkup(channelTitle), items };
}

function parseAtom(xml: string): ParsedFeed {
  const feedTitle = tagContent(xml.replace(/<entry\b[\s\S]*?<\/entry>/gi, ''), 'title');
  const items: FeedItem[] = [];
  const re = /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi;
  for (const match of xml.matchAll(re)) {
    const block = match[1];
    const title = stripMarkup(tagContent(block, 'title')) || '(untitled)';
    const id = tagContent(block, 'id');
    const link = firstTagWithAttr(block, 'link', 'rel', 'alternate') || firstTagWithAttr(block, 'link', 'rel', '');
    const enclosureUrl = firstTagWithAttr(block, 'link', 'rel', 'enclosure') || undefined;
    const published = tagContent(block, 'updated') || tagContent(block, 'published') || undefined;
    const fallbackLink = attrValue(/<link\b[^>]*>/i.exec(block)?.[0] || '', 'href');
    const finalLink = link || fallbackLink || enclosureUrl || '';
    items.push({
      id: id || finalLink || title,
      title,
      link: finalLink,
      enclosureUrl,
      pubDate: published,
    });
  }
  return { title: stripMarkup(feedTitle), items };
}

/** Parse RSS 2.0 or Atom XML into a normalized feed. Throws on non-feed input. */
export function parseFeed(xml: string): ParsedFeed {
  const text = String(xml || '').replace(/^\uFEFF/, '');
  if (!/<(rss|feed)\b/i.test(text) && !/<item\b/i.test(text) && !/<entry\b/i.test(text)) {
    throw new Error('[RSS] 响应不是有效的 RSS/Atom 订阅源');
  }
  if (/<feed\b/i.test(text) && !/<rss\b/i.test(text)) return parseAtom(text);
  const parsed = parseRss(text);
  if (parsed.items.length === 0 && /<entry\b/i.test(text)) return parseAtom(text);
  return parsed;
}

function splitKeywords(raw: string | undefined): string[] {
  return String(raw || '')
    .split(/[\n,，;；]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

/** Validate an optional user regex; returns an error message or null. */
export function validateFeedRegex(pattern: string | undefined): string | null {
  const value = String(pattern || '').trim();
  if (!value) return null;
  try {
    new RegExp(value, 'i');
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** True when an item passes include/exclude keyword (or regex) filters. */
export function matchFeedItem(item: Pick<FeedItem, 'title' | 'link'>, filter: FeedFilter): boolean {
  const haystack = `${item.title} ${item.link}`.toLowerCase();
  const includeRaw = String(filter.includeKeywords || '').trim();
  const exclude = splitKeywords(filter.excludeKeywords);
  if (filter.useRegex) {
    let includeRegex: RegExp | null = null;
    let excludeRegex: RegExp | null = null;
    try {
      if (includeRaw) includeRegex = new RegExp(includeRaw, 'i');
      if (filter.excludeKeywords) excludeRegex = new RegExp(String(filter.excludeKeywords), 'i');
    } catch {
      return false;
    }
    if (includeRegex && !includeRegex.test(`${item.title} ${item.link}`)) return false;
    if (excludeRegex && excludeRegex.test(`${item.title} ${item.link}`)) return false;
    return true;
  }
  if (includeRaw) {
    const includes = splitKeywords(includeRaw);
    if (includes.length && !includes.some((word) => haystack.includes(word))) return false;
  }
  if (exclude.length && exclude.some((word) => haystack.includes(word))) return false;
  return true;
}

/** Choose the URL to download for an item. */
export function itemDownloadUrl(item: FeedItem, mode: FeedDownloadMode = 'enclosure'): string {
  if (mode === 'link') return item.link || item.enclosureUrl || '';
  return item.enclosureUrl || item.link || '';
}

/** URL-safe stable key for dedupe when the feed has no guid. */
export function feedItemKey(item: FeedItem): string {
  return String(item.id || item.link || item.enclosureUrl || item.title).trim().slice(0, 400);
}