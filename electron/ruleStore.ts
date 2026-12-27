/** Persistent storage for automation rules (userData/rules.json). */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { DownloadRule } from '../shared/rules';
import { normalizeRule, normalizeRules } from '../shared/rules';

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
      throw new Error('规则至少需要一个匹配条件（域名/后缀/关键词/来源/大小）和一个动作');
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

  /** Async variant for tests. */
  async saveAllAsync(input: unknown): Promise<DownloadRule[]> {
    return this.saveAll(input);
  }
}

export function rulesFilePath(userDataDir: string): string {
  return path.join(userDataDir, 'rules.json');
}

/** Wait for any pending atomic write (currently writes are synchronous). */
export async function flushRuleStore(): Promise<void> {
  await fsp.mkdir('.', { recursive: true }).catch(() => undefined);
}