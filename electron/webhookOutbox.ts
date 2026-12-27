/**
 * Persistent webhook outbox: exponential-backoff retries, delivery history,
 * manual replay and secret rotation support (secret is resolved at send time).
 */

import fs from 'node:fs';
import path from 'node:path';
import type { DownloadTask } from '../shared/types';
import { deliverWebhook, type WebhookEvent } from './webhook';

export type WebhookDeliveryStatus = 'pending' | 'retrying' | 'success' | 'failed';

export interface WebhookDeliveryRecord {
  id: string;
  event: WebhookEvent;
  url: string;
  taskId: string;
  filename: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: number;
  createdAt: number;
  updatedAt: number;
  lastStatusCode?: number;
  lastError?: string;
  durationMs?: number;
  /** Task snapshot used to rebuild the signed payload for retries/replays. */
  task: DownloadTask;
}

export interface WebhookOutboxOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Called on every attempt so a rotated webhookSecret takes effect immediately. */
  secretProvider?: () => string | undefined;
  now?: () => number;
  maxRecords?: number;
}

function defaultFetch(): typeof fetch {
  return fetch;
}

export class WebhookOutbox {
  private records: WebhookDeliveryRecord[] = [];
  private processing: Promise<void> | null = null;

  constructor(private readonly filePath: string, private readonly options: WebhookOutboxOptions = {}) {
    this.load();
  }

  private now(): number {
    return this.options.now ? this.options.now() : Date.now();
  }

  private maxAttempts(): number {
    return Math.max(1, Math.floor(this.options.maxAttempts ?? 5));
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as { records?: unknown };
      if (!Array.isArray(raw.records)) return;
      const valid = raw.records.filter((item): item is WebhookDeliveryRecord => {
        if (!item || typeof item !== 'object') return false;
        const rec = item as Partial<WebhookDeliveryRecord>;
        return typeof rec.id === 'string' && typeof rec.event === 'string' && typeof rec.url === 'string' && Boolean(rec.task);
      });
      this.records = valid;
    } catch {
      this.records = [];
    }
  }

  private persist(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const limit = Math.max(10, Math.floor(this.options.maxRecords ?? 200));
      if (this.records.length > limit) {
        const active = this.records.filter((r) => r.status === 'pending' || r.status === 'retrying');
        const finished = this.records
          .filter((r) => r.status === 'success' || r.status === 'failed')
          .sort((a, b) => b.createdAt - a.createdAt);
        const merged = [...active, ...finished].sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
        this.records = merged;
      }
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, records: this.records }, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      /* outbox persistence is best effort; records remain in memory */
    }
  }

  list(): WebhookDeliveryRecord[] {
    return [...this.records].sort((a, b) => b.createdAt - a.createdAt);
  }

  get(id: string): WebhookDeliveryRecord | undefined {
    return this.records.find((record) => record.id === id);
  }

  enqueue(event: WebhookEvent, task: DownloadTask, url: string): WebhookDeliveryRecord {
    const now = this.now();
    const record: WebhookDeliveryRecord = {
      id: `wh-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      event,
      url,
      taskId: task.id,
      filename: task.filename,
      status: 'pending',
      attempts: 0,
      maxAttempts: this.maxAttempts(),
      nextAttemptAt: now,
      createdAt: now,
      updatedAt: now,
      // Snapshot the task so later mutations (retry, path changes) do not alter the event payload.
      task: JSON.parse(JSON.stringify(task)) as DownloadTask,
    };
    this.records.push(record);
    this.persist();
    return record;
  }

  /** Replay a delivery: resets backoff/attempts and leaves the original URL/event intact. */
  replay(id: string): WebhookDeliveryRecord | null {
    const record = this.get(id);
    if (!record) return null;
    const now = this.now();
    record.attempts = 0;
    record.maxAttempts = this.maxAttempts();
    record.status = 'pending';
    record.nextAttemptAt = now;
    record.lastError = undefined;
    record.lastStatusCode = undefined;
    record.durationMs = undefined;
    record.updatedAt = now;
    this.persist();
    return record;
  }

  remove(id: string): boolean {
    const next = this.records.filter((record) => record.id !== id);
    if (next.length === this.records.length) return false;
    this.records = next;
    this.persist();
    return true;
  }

  clearFinished(): number {
    const before = this.records.length;
    this.records = this.records.filter((record) => record.status === 'pending' || record.status === 'retrying');
    const removed = before - this.records.length;
    if (removed) this.persist();
    return removed;
  }

  private async attemptDelivery(record: WebhookDeliveryRecord): Promise<WebhookDeliveryRecord> {
    const started = this.now();
    record.attempts += 1;
    record.updatedAt = started;
    try {
      const secret = this.options.secretProvider ? this.options.secretProvider() : undefined;
      const result = await deliverWebhook({
        url: record.url,
        secret,
        event: record.event,
        task: record.task,
        timeoutMs: this.options.timeoutMs,
        fetchImpl: this.options.fetchImpl || defaultFetch(),
      });
      const finished = this.now();
      record.status = 'success';
      record.lastStatusCode = result.status;
      record.lastError = undefined;
      record.durationMs = Math.max(0, finished - started);
      record.updatedAt = finished;
    } catch (error) {
      const finished = this.now();
      const message = error instanceof Error ? error.message : String(error);
      const exhausted = record.attempts >= record.maxAttempts;
      record.status = exhausted ? 'failed' : 'retrying';
      record.lastError = message.slice(0, 500);
      record.durationMs = Math.max(0, finished - started);
      const base = Math.max(10, this.options.baseDelayMs ?? 2000);
      const maxDelay = Math.max(base, this.options.maxDelayMs ?? 300_000);
      const delay = Math.min(maxDelay, base * 2 ** Math.max(0, record.attempts - 1));
      record.nextAttemptAt = finished + delay;
      record.updatedAt = finished;
    }
    this.persist();
    return record;
  }

  /** Deliver all due pending/retrying records sequentially; concurrent callers share one run. */
  async processDue(now?: number): Promise<{ processed: number; succeeded: number; failed: number }> {
    if (this.processing) {
      await this.processing;
      return { processed: 0, succeeded: 0, failed: 0 };
    }
    const clock = now ?? this.now();
    let processed = 0;
    let succeeded = 0;
    let failed = 0;
    this.processing = (async () => {
      const due = this.records
        .filter((record) => (record.status === 'pending' || record.status === 'retrying') && record.nextAttemptAt <= clock)
        .sort((a, b) => a.createdAt - b.createdAt);
      for (const record of due) {
        const beforeStatus = record.status;
        // Another caller may have replayed/removed while this run is active.
        if (!this.records.includes(record)) continue;
        if (beforeStatus !== 'pending' && beforeStatus !== 'retrying') continue;
        await this.attemptDelivery(record);
        processed += 1;
        if (record.status === 'success') succeeded += 1;
        else if (record.status === 'failed') failed += 1;
      }
    })();
    try {
      await this.processing;
    } finally {
      this.processing = null;
    }
    return { processed, succeeded, failed };
  }

  /** Next wake-up time for pending/retrying deliveries, or null if none waiting. */
  nextWakeUpAt(): number | null {
    let next: number | null = null;
    for (const record of this.records) {
      if (record.status !== 'pending' && record.status !== 'retrying') continue;
      if (next === null || record.nextAttemptAt < next) next = record.nextAttemptAt;
    }
    return next;
  }
}