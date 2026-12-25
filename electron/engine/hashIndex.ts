/**
 * Persistent SHA-256 index of completed files.
 * Used for duplicate-content hints after completion and for cleanup suggestions.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { DuplicateGroup } from '../../shared/ipc';

export interface HashRecord {
  sha256: string;
  taskId: string;
  filename: string;
  path: string;
  size: number;
  createdAt: string;
}

interface HashIndexFile {
  version: number;
  records: HashRecord[];
}

const MAX_RECORDS = 5000;

function normalizePathKey(filePath: string): string {
  return path.resolve(filePath).toLowerCase();
}

export class HashIndex {
  private records: HashRecord[] = [];

  constructor(private readonly filePath: string) {
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const data = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<HashIndexFile>;
      if (!data || !Array.isArray(data.records)) return;
      this.records = data.records.filter(
        (item): item is HashRecord =>
          Boolean(item) &&
          typeof item.sha256 === 'string' &&
          /^[a-f0-9]{64}$/i.test(item.sha256) &&
          typeof item.path === 'string' &&
          item.path.length > 0,
      );
    } catch {
      this.records = [];
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const payload: HashIndexFile = { version: 1, records: this.records.slice(-MAX_RECORDS) };
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      /* index persistence is best effort */
    }
  }

  list(): HashRecord[] {
    return [...this.records];
  }

  /** Record a finished file; replaces any earlier record for the same task. */
  record(entry: Omit<HashRecord, 'createdAt'> & { createdAt?: string }): void {
    const sha256 = entry.sha256.toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sha256)) return;
    const key = normalizePathKey(entry.path);
    this.records = this.records.filter(
      (item) => item.taskId !== entry.taskId && normalizePathKey(item.path) !== key,
    );
    this.records.push({
      sha256,
      taskId: entry.taskId,
      filename: entry.filename,
      path: entry.path,
      size: Math.max(0, Number(entry.size) || 0),
      createdAt: entry.createdAt || new Date().toISOString(),
    });
    if (this.records.length > MAX_RECORDS) this.records = this.records.slice(-MAX_RECORDS);
    this.save();
  }

  /** Earlier records with the same content hash (optionally excluding one task). */
  findByHash(sha256: string, excludeTaskId?: string): HashRecord[] {
    const target = String(sha256 || '').toLowerCase();
    return this.records.filter((item) => item.sha256 === target && item.taskId !== excludeTaskId);
  }

  removeTask(taskId: string): void {
    const before = this.records.length;
    this.records = this.records.filter((item) => item.taskId !== taskId);
    if (this.records.length !== before) this.save();
  }

  /** Drop records whose files no longer exist on disk. */
  pruneMissing(): number {
    const before = this.records.length;
    this.records = this.records.filter((item) => {
      try {
        return fs.existsSync(item.path);
      } catch {
        return false;
      }
    });
    if (this.records.length !== before) this.save();
    return before - this.records.length;
  }

  /** Groups of two or more existing files sharing the same SHA-256. */
  duplicateGroups(): DuplicateGroup[] {
    this.pruneMissing();
    const byHash = new Map<string, HashRecord[]>();
    for (const record of this.records) {
      const list = byHash.get(record.sha256) || [];
      // De-duplicate identical paths within a group.
      if (!list.some((item) => normalizePathKey(item.path) === normalizePathKey(record.path))) {
        list.push(record);
      }
      byHash.set(record.sha256, list);
    }
    const groups: DuplicateGroup[] = [];
    for (const [sha256, records] of byHash) {
      if (records.length < 2) continue;
      const files = records
        .map((item) => ({
          path: item.path,
          name: item.filename || path.basename(item.path),
          size: item.size,
          taskId: item.taskId,
          createdAt: item.createdAt,
        }))
        .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
      const totalBytes = files.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
      groups.push({ sha256, files, totalBytes, suggestedKeep: files[0].path });
    }
    return groups.sort((a, b) => b.totalBytes - a.totalBytes);
  }

  /** True when the given absolute path belongs to an indexed record. */
  ownsPath(targetPath: string): boolean {
    const key = normalizePathKey(targetPath);
    return this.records.some((item) => normalizePathKey(item.path) === key);
  }

  removePaths(paths: string[]): number {
    const keys = new Set(paths.map((item) => normalizePathKey(item)));
    const before = this.records.length;
    this.records = this.records.filter((item) => !keys.has(normalizePathKey(item.path)));
    if (this.records.length !== before) this.save();
    return before - this.records.length;
  }
}