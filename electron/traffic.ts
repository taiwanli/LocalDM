/**
 * Traffic statistics + recent speed samples (global and per task).
 * Samples are collected by the main process on a fixed interval while tasks run.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { DownloadTask } from '../shared/types';
import type { TrafficSample, TrafficSnapshot } from '../shared/ipc';

interface TrafficFile {
  version: number;
  totalBytes: number;
  byDay: Record<string, number>;
  globalSamples: TrafficSample[];
}

const MAX_SAMPLES = 120;
const MAX_TASK_KEYS = 200;
const MAX_DAY_KEYS = 60;
const FLUSH_INTERVAL_MS = 15_000;

export function dayKey(now: Date | number): string {
  const d = typeof now === 'number' ? new Date(now) : now;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isActiveStatus(status: DownloadTask['status']): boolean {
  return status === 'downloading' || status === 'merging' || status === 'probing';
}

export class TrafficTracker {
  private totalBytes = 0;
  private byDay: Record<string, number> = {};
  private globalSamples: TrafficSample[] = [];
  private taskSamples = new Map<string, TrafficSample[]>();
  private activeBps = 0;
  private lastSampleAt: number | null = null;
  private lastSpeed = 0;
  private lastFlushAt = 0;

  constructor(private readonly storePath: string) {
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.storePath)) return;
      const data = JSON.parse(fs.readFileSync(this.storePath, 'utf8')) as Partial<TrafficFile>;
      this.totalBytes = Math.max(0, Number(data.totalBytes) || 0);
      this.byDay = {};
      if (data.byDay && typeof data.byDay === 'object') {
        for (const [key, value] of Object.entries(data.byDay)) {
          if (/^\d{4}-\d{2}-\d{2}$/.test(key)) this.byDay[key] = Math.max(0, Number(value) || 0);
        }
      }
      this.globalSamples = Array.isArray(data.globalSamples)
        ? data.globalSamples.filter(
            (item): item is TrafficSample =>
              Boolean(item) && Number.isFinite(item.t) && Number.isFinite(item.bps),
          )
        : [];
      this.pruneDays();
    } catch {
      this.totalBytes = 0;
      this.byDay = {};
      this.globalSamples = [];
    }
  }

  private pruneDays(): void {
    const keys = Object.keys(this.byDay).sort();
    while (keys.length > MAX_DAY_KEYS) {
      const oldest = keys.shift();
      if (oldest) delete this.byDay[oldest];
    }
  }

  /** Persist current totals and samples. Best effort. */
  flush(force = false): void {
    const now = Date.now();
    if (!force && now - this.lastFlushAt < FLUSH_INTERVAL_MS) return;
    this.lastFlushAt = now;
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      const payload: TrafficFile = {
        version: 1,
        totalBytes: this.totalBytes,
        byDay: this.byDay,
        globalSamples: this.globalSamples.slice(-MAX_SAMPLES),
      };
      const tmp = `${this.storePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmp, this.storePath);
    } catch {
      /* stats persistence is best effort */
    }
  }

  /** Record one sampling tick. Uses trapezoidal integration for byte totals. */
  sample(tasks: DownloadTask[], now: number = Date.now()): void {
    let speed = 0;
    for (const task of tasks) {
      if (task.status === 'downloading' && Number(task.speedBps) > 0) speed += Number(task.speedBps) || 0;
    }
    if (this.lastSampleAt !== null) {
      const dt = Math.min(10, Math.max(0, (now - this.lastSampleAt) / 1000));
      if (dt > 0 && (speed > 0 || this.lastSpeed > 0)) {
        const bytes = Math.round(((speed + this.lastSpeed) / 2) * dt);
        if (bytes > 0) {
          this.totalBytes += bytes;
          const key = dayKey(now);
          this.byDay[key] = (this.byDay[key] || 0) + bytes;
          this.pruneDays();
        }
      }
    }
    this.lastSampleAt = now;
    this.lastSpeed = speed;
    this.activeBps = speed;
    this.globalSamples.push({ t: now, bps: speed });
    if (this.globalSamples.length > MAX_SAMPLES) this.globalSamples = this.globalSamples.slice(-MAX_SAMPLES);

    const liveIds: string[] = [];
    for (const task of tasks) {
      if (!isActiveStatus(task.status)) continue;
      liveIds.push(task.id);
      const list = this.taskSamples.get(task.id) || [];
      list.push({ t: now, bps: task.status === 'downloading' ? Number(task.speedBps) || 0 : 0 });
      if (list.length > MAX_SAMPLES) list.splice(0, list.length - MAX_SAMPLES);
      this.taskSamples.set(task.id, list);
    }
    // Drop sample history for tasks that no longer exist or finished long ago.
    const known = new Set(tasks.map((task) => task.id));
    for (const id of [...this.taskSamples.keys()]) {
      if (!known.has(id)) this.taskSamples.delete(id);
    }
    while (this.taskSamples.size > MAX_TASK_KEYS) {
      const oldest = this.taskSamples.keys().next().value as string | undefined;
      if (!oldest) break;
      this.taskSamples.delete(oldest);
    }
    this.flush();
  }

  snapshot(now: Date = new Date()): TrafficSnapshot {
    const days: Array<{ day: string; bytes: number }> = [];
    for (let offset = 6; offset >= 0; offset -= 1) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
      const key = dayKey(d);
      days.push({ day: key, bytes: this.byDay[key] || 0 });
    }
    const taskSamples: Record<string, TrafficSample[]> = {};
    for (const [id, samples] of this.taskSamples) taskSamples[id] = [...samples];
    return {
      totalBytes: this.totalBytes,
      todayBytes: this.byDay[dayKey(now)] || 0,
      byDay: days,
      activeBps: this.activeBps,
      globalSamples: [...this.globalSamples],
      taskSamples,
    };
  }
}