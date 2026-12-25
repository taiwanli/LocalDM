import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

let logFile: string | null = null;
let tasksLogDir: string | null = null;

/** app.log rotates at 2 MB keeping 3 backups; per-task logs rotate at 1 MB keeping 1 backup. */
const APP_LOG_MAX_BYTES = 2 * 1024 * 1024;
const APP_LOG_BACKUPS = 3;
const TASK_LOG_MAX_BYTES = 1 * 1024 * 1024;
const TASK_LOG_BACKUPS = 1;

export function initLogger(userDataDir: string): void {
  const dir = path.join(userDataDir, 'logs');
  tasksLogDir = path.join(dir, 'tasks');
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(tasksLogDir, { recursive: true });
  logFile = path.join(dir, 'app.log');
  log('logger initialized', logFile);
}

export function getLogDir(): string | null {
  return logFile ? path.dirname(logFile) : null;
}

/** Rename file → file.1 (shifting older backups) when it exceeds maxBytes. */
function rotateIfNeeded(file: string, maxBytes: number, backups: number): void {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size < maxBytes) return;
    for (let i = backups; i >= 2; i -= 1) {
      const from = `${file}.${i - 1}`;
      const to = `${file}.${i}`;
      if (fs.existsSync(from)) {
        fs.rmSync(to, { force: true });
        fs.renameSync(from, to);
      }
    }
    fs.rmSync(`${file}.1`, { force: true });
    fs.renameSync(file, `${file}.1`);
  } catch {
    /* ignore rotation errors — logging must never crash the app */
  }
}

export function log(...parts: unknown[]): void {
  const line = formatLine('', parts);
  try {
    if (logFile) {
      rotateIfNeeded(logFile, APP_LOG_MAX_BYTES, APP_LOG_BACKUPS);
      fs.appendFileSync(logFile, line, 'utf8');
    }
  } catch {
    /* ignore log I/O errors */
  }
  console.log(`[LocalDM]${line.trimEnd()}`);
}

export function logError(...parts: unknown[]): void {
  const line = formatLine('ERROR ', parts);
  try {
    if (logFile) {
      rotateIfNeeded(logFile, APP_LOG_MAX_BYTES, APP_LOG_BACKUPS);
      fs.appendFileSync(logFile, line, 'utf8');
    }
  } catch {
    /* ignore */
  }
  console.error(`[LocalDM]${line.trimEnd()}`);
}

/** Per-task log under UserData/LocalDM/logs/tasks/<id>.log */
export function logTask(taskId: string, ...parts: unknown[]): void {
  if (!taskId) return;
  const safeId = safeTaskId(taskId);
  if (!tasksLogDir) {
    log('task', safeId, ...parts);
    return;
  }
  const file = path.join(tasksLogDir, `${safeId}.log`);
  const line = formatLine('', parts);
  try {
    fs.mkdirSync(tasksLogDir, { recursive: true });
    rotateIfNeeded(file, TASK_LOG_MAX_BYTES, TASK_LOG_BACKUPS);
    fs.appendFileSync(file, line, 'utf8');
  } catch {
    /* ignore */
  }
  try {
    if (logFile) {
      rotateIfNeeded(logFile, APP_LOG_MAX_BYTES, APP_LOG_BACKUPS);
      fs.appendFileSync(logFile, line.replace(']', `] task=${safeId}`), 'utf8');
    }
  } catch {
    /* ignore */
  }
}

export function taskLogPath(taskId: string): string {
  return path.join(tasksLogDir || '', `${safeTaskId(taskId)}.log`);
}

/** Remove a task's log plus its rotation backup (called when the task is removed/cleared). */
export async function deleteTaskLog(taskId: string): Promise<void> {
  if (!tasksLogDir || !taskId) return;
  const file = path.join(tasksLogDir, `${safeTaskId(taskId)}.log`);
  await fsp.rm(file, { force: true }).catch(() => undefined);
  await fsp.rm(`${file}.1`, { force: true }).catch(() => undefined);
}

function safeTaskId(taskId: string): string {
  return taskId.replace(/[^\w.-]/g, '_').slice(0, 80);
}

function formatLine(level: string, parts: unknown[]): string {
  return `[${new Date().toISOString()}] ${level}${parts
    .map((item) => (typeof item === 'string' ? item : safeJson(item)))
    .join(' ')}\n`;
}

function safeJson(value: unknown): string {
  if (value instanceof Error) {
    return value.stack ? `${value.message} | ${value.stack.split('\n')[0]}` : value.message;
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}