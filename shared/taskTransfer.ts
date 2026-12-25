/** Export / import task records as portable JSON with optional download-folder remapping. */

import type { DownloadTask, TaskStatus } from './types';

export const TASK_TRANSFER_FORMAT = 'localdm-tasks';
export const TASK_TRANSFER_VERSION = 1;

export interface TaskTransferFile {
  format: typeof TASK_TRANSFER_FORMAT;
  version: number;
  exportedAt: string;
  rootDir: string;
  tasks: DownloadTask[];
}

export interface ParsedTaskTransfer {
  exportedAt: string;
  rootDir: string;
  tasks: DownloadTask[];
}

const VALID_STATUSES = new Set<TaskStatus>([
  'queued',
  'probing',
  'downloading',
  'paused',
  'merging',
  'completed',
  'failed',
  'cancelled',
]);

function toWinPath(value: string): string {
  return String(value || '').trim().replace(/\//g, '\\').replace(/\\+$/, '');
}

/** Strip volatile runtime fields before exporting. */
export function sanitizeTaskForExport(task: DownloadTask): DownloadTask {
  return {
    ...task,
    speedBps: 0,
    etaSeconds: null,
    effectiveConnections: undefined,
  };
}

export function serializeTasks(
  tasks: DownloadTask[],
  rootDir: string,
  exportedAt: Date = new Date(),
): string {
  const payload: TaskTransferFile = {
    format: TASK_TRANSFER_FORMAT,
    version: TASK_TRANSFER_VERSION,
    exportedAt: exportedAt.toISOString(),
    rootDir: toWinPath(rootDir),
    tasks: tasks.map(sanitizeTaskForExport),
  };
  return JSON.stringify(payload, null, 2);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function coerceTask(raw: unknown): DownloadTask | null {
  if (!isRecord(raw)) return null;
  const id = String(raw.id || '').trim();
  const url = String(raw.url || '').trim();
  const filename = String(raw.filename || '').trim();
  const savePath = String(raw.savePath || '').trim();
  if (!id || !url || !filename || !savePath) return null;
  const statusRaw = String(raw.status || 'paused') as TaskStatus;
  const status: TaskStatus = VALID_STATUSES.has(statusRaw) ? statusRaw : 'paused';
  const segments = Array.isArray(raw.segments)
    ? raw.segments
        .filter((seg): seg is Record<string, unknown> => isRecord(seg))
        .map((seg) => ({
          start: Number(seg.start) || 0,
          end: Number(seg.end) || 0,
          done: Number(seg.done) || 0,
        }))
    : [];
  const headers = isRecord(raw.headers)
    ? Object.fromEntries(
        Object.entries(raw.headers).filter(
          (entry): entry is [string, string] => typeof entry[0] === 'string' && typeof entry[1] === 'string',
        ),
      )
    : {};
  const task: DownloadTask = {
    id,
    url,
    pageUrl: typeof raw.pageUrl === 'string' ? raw.pageUrl : undefined,
    title: typeof raw.title === 'string' ? raw.title : undefined,
    filename,
    savePath,
    category: (typeof raw.category === 'string' ? raw.category : 'other') as DownloadTask['category'],
    status,
    totalBytes: Math.max(0, Number(raw.totalBytes) || 0),
    doneBytes: Math.max(0, Number(raw.doneBytes) || 0),
    speedBps: 0,
    etaSeconds: null,
    canResume: Boolean(raw.canResume),
    mediaKind: (typeof raw.mediaKind === 'string' ? raw.mediaKind : 'direct') as DownloadTask['mediaKind'],
    segments,
    headers,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
  // Carry optional fields only when they have the expected primitive type.
  const optionalStrings = [
    'sha256',
    'expectedSha256',
    'scheduledAt',
    'repeatTime',
    'error',
    'duplicateOfTaskId',
  ] as const;
  for (const key of optionalStrings) {
    if (typeof raw[key] === 'string') (task as unknown as Record<string, unknown>)[key] = raw[key];
  }
  const optionalNumbers = [
    'speedLimitBps',
    'retryCount',
    'checksumFiles',
    'priority',
    'repeatWeekday',
    'duplicateCount',
  ] as const;
  for (const key of optionalNumbers) {
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key] as number)) {
      (task as unknown as Record<string, unknown>)[key] = raw[key];
    }
  }
  const optionalBooleans = ['repeatCatchUp', 'mediaSubtitles', 'mediaThumbnail'] as const;
  for (const key of optionalBooleans) {
    if (typeof raw[key] === 'boolean') (task as unknown as Record<string, unknown>)[key] = raw[key];
  }
  for (const key of ['checksumStatus', 'mediaQuality', 'repeatRule', 'mediaAudioFormat'] as const) {
    if (typeof raw[key] === 'string') (task as unknown as Record<string, unknown>)[key] = raw[key];
  }
  return task;
}

/** Parse an exported task file. Accepts either the object format or a bare task array. */
export function parseTaskTransfer(text: string): ParsedTaskTransfer {
  let data: unknown;
  try {
    data = JSON.parse(String(text || ''));
  } catch {
    throw new Error('[TaskTransfer] 文件不是有效的 JSON');
  }
  let rawTasks: unknown[];
  let rootDir = '';
  let exportedAt = '';
  if (Array.isArray(data)) {
    rawTasks = data;
  } else if (isRecord(data)) {
    if (data.format !== undefined && data.format !== TASK_TRANSFER_FORMAT) {
      throw new Error('[TaskTransfer] 不是 LocalDM 任务导出文件');
    }
    if (!Array.isArray(data.tasks)) throw new Error('[TaskTransfer] 缺少 tasks 数组');
    rawTasks = data.tasks;
    rootDir = typeof data.rootDir === 'string' ? toWinPath(data.rootDir) : '';
    exportedAt = typeof data.exportedAt === 'string' ? data.exportedAt : '';
  } else {
    throw new Error('[TaskTransfer] 任务文件格式不正确');
  }
  const seen = new Set<string>();
  const tasks: DownloadTask[] = [];
  for (const raw of rawTasks) {
    const task = coerceTask(raw);
    if (!task) continue;
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    tasks.push(task);
  }
  return { exportedAt, rootDir, tasks };
}

/** Replace a leading directory prefix (case-insensitive on Windows paths). */
export function remapSavePath(
  savePath: string,
  fromRoot: string,
  toRoot: string,
): { savePath: string; remapped: boolean } {
  const from = toWinPath(fromRoot);
  const to = toWinPath(toRoot);
  const target = String(savePath || '');
  if (!from || !to) return { savePath: target, remapped: false };
  const normalized = toWinPath(target);
  const prefix = `${from}\\`;
  if (normalized.toLowerCase().startsWith(prefix.toLowerCase())) {
    return { savePath: to + normalized.slice(from.length), remapped: true };
  }
  if (normalized.toLowerCase() === from.toLowerCase()) {
    return { savePath: to, remapped: true };
  }
  return { savePath: target, remapped: false };
}

/** Map imported statuses so nothing starts downloading without an explicit user action. */
export function statusForImport(status: TaskStatus): TaskStatus {
  if (status === 'completed') return 'completed';
  if (status === 'failed') return 'failed';
  return 'paused';
}

export interface PrepareImportOptions {
  existingIds: Set<string>;
  fromRoot: string;
  toRoot: string;
  newId: () => string;
  now?: number;
}

export interface PrepareImportResult {
  task: DownloadTask;
  remapped: boolean;
  renamedId: boolean;
}

/** Prepare one imported task: new id on collision, remapped path, safe status. */
export function prepareImportedTask(task: DownloadTask, options: PrepareImportOptions): PrepareImportResult {
  const nowIso = new Date(options.now ?? Date.now()).toISOString();
  let id = task.id;
  let renamedId = false;
  if (options.existingIds.has(id)) {
    id = options.newId();
    while (options.existingIds.has(id)) id = options.newId();
    renamedId = true;
  }
  const remappedPath = remapSavePath(task.savePath, options.fromRoot, options.toRoot);
  const filename = remappedPath.savePath.split(/[\\/]/).filter(Boolean).pop() || task.filename;
  const next: DownloadTask = {
    ...task,
    id,
    savePath: remappedPath.savePath,
    filename,
    status: statusForImport(task.status),
    speedBps: 0,
    etaSeconds: null,
    segments: statusForImport(task.status) === 'completed' ? task.segments : [],
    updatedAt: nowIso,
  };
  return { task: next, remapped: remappedPath.remapped, renamedId };
}