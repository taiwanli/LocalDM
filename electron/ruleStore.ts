/** Persistent storage for automation rules (userData/rules.json). */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { DownloadRule, RuleHit } from '../shared/rules';
import { normalizeRule, normalizeRules } from '../shared/rules';

export type { RuleHit };

export class RuleStore {
  constructor(private readonly filePath: string) {}

  list(): DownloadRule[] {
    try {
      if (!fs.existsSync(this.filePath)) return [];
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      return normalizeRules(raw);
    } catch {
      return [];
    }
  }

  private writeSync(rules: DownloadRule[]): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, rules }, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  saveAll(input: unknown): DownloadRule[] {
    const rules = normalizeRules(input);
    this.writeSync(rules);
    return rules;
  }

  upsert(input: unknown): { rule: DownloadRule; rules: DownloadRule[] } {
    const normalized = normalizeRule(input, this.list().length);
    if (!normalized) {
      throw new Error('规则至少需要一个匹配条件（域名/后缀/关键词/正则/来源/大小）和一个动作');
    }
    const rules = this.list();
    const index = rules.findIndex((item) => item.id === normalized.id);
    if (index >= 0) rules[index] = normalized;
    else rules.push(normalized);
    this.writeSync(rules);
    return { rule: normalized, rules };
  }

  remove(id: string): boolean {
    const rules = this.list();
    const next = rules.filter((item) => item.id !== id);
    if (next.length === rules.length) return false;
    this.writeSync(next);
    return true;
  }

  /** Reorder existing rules according to the provided id list; unknown ids are ignored, omitted rules keep relative order at the end. */
  reorder(ids: string[]): DownloadRule[] {
    const rules = this.list();
    const byId = new Map(rules.map((rule) => [rule.id, rule]));
    const ordered: DownloadRule[] = [];
    for (const id of ids) {
      const rule = byId.get(id);
      if (!rule) continue;
      byId.delete(id);
      ordered.push(rule);
    }
    for (const rule of rules) {
      if (byId.has(rule.id)) ordered.push(rule);
    }
    this.writeSync(ordered);
    return ordered;
  }

  /** Async variant for tests. */
  async saveAllAsync(input: unknown): Promise<DownloadRule[]> {
    return this.saveAll(input);
  }
}

export function rulesFilePath(userDataDir: string): string {
  return path.join(userDataDir, 'rules.json');
}

export function ruleHitsFilePath(userDataDir: string): string {
  return path.join(userDataDir, 'rule-hits.json');
}

/** Persistent ring buffer of recent rule matches (newest first, max 200). */
export class RuleHitStore {
  constructor(private readonly filePath: string, private readonly limit = 200) {}

  list(): RuleHit[] {
    try {
      if (!fs.existsSync(this.filePath)) return [];
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as { hits?: unknown };
      if (!Array.isArray(raw.hits)) return [];
      return raw.hits.filter((item): item is RuleHit => {
        if (!item || typeof item !== 'object') return false;
        const hit = item as Partial<RuleHit>;
        return typeof hit.id === 'string' && typeof hit.ruleId === 'string' && typeof hit.url === 'string';
      });
    } catch {
      return [];
    }
  }

  record(hit: Omit<RuleHit, 'id' | 'at'> & { at?: string }): RuleHit {
    const entry: RuleHit = {
      id: `hit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      at: hit.at || new Date().toISOString(),
      ruleId: hit.ruleId,
      ruleName: hit.ruleName,
      url: hit.url,
      filename: hit.filename,
      source: hit.source,
      ...(hit.taskId ? { taskId: hit.taskId } : {}),
    };
    const next = [entry, ...this.list()].slice(0, this.limit);
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, hits: next }, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      /* hit history is best-effort */
    }
    return entry;
  }

  clear(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(this.filePath, JSON.stringify({ version: 1, hits: [] }, null, 2), 'utf8');
    } catch {
      /* ignore */
    }
  }
}

/** Wait for any pending atomic write (currently writes are synchronous). */
export async function flushRuleStore(): Promise<void> {
  await fsp.mkdir('.', { recursive: true }).catch(() => undefined);
}