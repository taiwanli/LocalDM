/**
 * Post-completion helpers: SHA-256 checksum, disk-space preflight and archive moves.
 * Pure Node module so smoke tests can exercise it without Electron.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { uniqueFilename } from '../../shared/url';
import type { DownloadTask } from '../../shared/types';

/** Extra free space required beyond the file size when checking the target drive. */
export const DISK_SPACE_MARGIN_BYTES = 64 * 1024 * 1024;

export function normalizeSha256(input: unknown): string | undefined {
  const value = String(input ?? '')
    .trim()
    .toLowerCase();
  return /^[a-f0-9]{64}$/.test(value) ? value : undefined;
}

function shortBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

/** Stream a file through SHA-256 without loading it into memory. */
export async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/** Free bytes available for the current user on the volume containing targetPath. */
export async function getFreeDiskSpace(targetPath: string): Promise<number | null> {
  try {
    const dir = path.dirname(targetPath);
    await fsp.mkdir(dir, { recursive: true });
    const stats = await fsp.statfs(dir);
    const free = Number(stats.bavail) * Number(stats.bsize);
    return Number.isFinite(free) && free >= 0 ? free : null;
  } catch {
    return null;
  }
}

/**
 * Throw a [DiskSpace] error when the target volume cannot hold neededBytes plus margin.
 * Returns silently when the platform cannot report disk space.
 */
export async function assertEnoughDiskSpace(
  savePath: string,
  neededBytes: number,
  marginBytes = DISK_SPACE_MARGIN_BYTES,
): Promise<void> {
  if (!Number.isFinite(neededBytes) || neededBytes <= 0) return;
  const free = await getFreeDiskSpace(savePath);
  if (free === null) return;
  const margin = Math.max(0, Math.min(marginBytes, Math.ceil(neededBytes * 0.05)));
  const required = neededBytes + margin;
  if (free < required) {
    throw new Error(
      `[DiskSpace] 磁盘空间不足：需要 ${shortBytes(required)}（含余量），可用 ${shortBytes(free)}，目标：${path.dirname(savePath)}`,
    );
  }
}

/**
 * Move a single completed file into destDir. The destination name is de-duplicated so an
 * existing archived file is never overwritten. Falls back to copy+delete across volumes.
 */
export async function moveFileToDir(
  sourcePath: string,
  destDir: string,
  preferredName?: string,
): Promise<string> {
  const resolvedSource = path.resolve(sourcePath);
  const st = await fsp.stat(resolvedSource);
  if (!st.isFile()) {
    throw new Error('[Archive] 仅支持归档单个文件（目录任务请使用 moveEntryToDir）');
  }
  const dir = path.resolve(destDir);
  await fsp.mkdir(dir, { recursive: true });
  const baseName = preferredName?.trim() || path.basename(resolvedSource);
  const samePath = path.join(dir, baseName);
  if (path.resolve(samePath) === resolvedSource) return resolvedSource;
  // uniqueFilename returns a base name and probes existence via the callback.
  const destName = uniqueFilename(dir, baseName, (candidate) => fs.existsSync(candidate));
  const dest = path.join(dir, destName);
  try {
    await fsp.rename(resolvedSource, dest);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EXDEV' && code !== 'EPERM') throw error;
    // Cross-volume move (or Windows rename blocked): copy then remove the source.
    await fsp.copyFile(resolvedSource, dest);
    await fsp.unlink(resolvedSource);
  }
  return dest;
}

export const CHECKSUM_MANIFEST_NAME = 'checksums.txt';

export interface DirectoryChecksumResult {
  /** SHA-256 of the manifest file contents. */
  manifestSha256: string;
  /** Number of files hashed (checksums.txt itself excluded). */
  fileCount: number;
  /** Absolute path of the written checksums.txt. */
  manifestPath: string;
}

/** Recursively list files under dir, sorted by relative POSIX-style path for stable manifests. */
async function listFilesRecursive(dir: string, base = dir): Promise<string[]> {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFilesRecursive(full, base)));
    } else if (entry.isFile()) {
      const rel = path.relative(base, full).split(path.sep).join('/');
      out.push(rel);
    }
  }
  return out.sort((a, b) => a.localeCompare(b));
}

/**
 * Hash every file in a completed directory task and write checksums.txt inside it.
 * Returns the SHA-256 of the manifest text itself (used as the task-level checksum).
 */
export async function sha256Directory(dirPath: string): Promise<DirectoryChecksumResult> {
  const root = path.resolve(dirPath);
  const files = (await listFilesRecursive(root)).filter(
    (rel) => path.basename(rel).toLowerCase() !== CHECKSUM_MANIFEST_NAME,
  );
  const lines: string[] = [];
  for (const rel of files) {
    const hash = await sha256File(path.join(root, ...rel.split('/')));
    lines.push(`${hash}  ${rel}`);
  }
  const manifest = lines.length ? `${lines.join('\n')}\n` : '';
  const manifestPath = path.join(root, CHECKSUM_MANIFEST_NAME);
  await fsp.writeFile(manifestPath, manifest, 'utf8');
  const manifestSha256 = crypto.createHash('sha256').update(manifest, 'utf8').digest('hex');
  return { manifestSha256, fileCount: files.length, manifestPath };
}

/** Move a file or directory into destDir; names are de-duplicated, cross-volume copies allowed. */
export async function moveEntryToDir(
  sourcePath: string,
  destDir: string,
  preferredName?: string,
): Promise<string> {
  const st = await fsp.stat(sourcePath).catch(() => null);
  if (!st) throw new Error('[Archive] 源路径不存在');
  if (st.isFile()) return moveFileToDir(sourcePath, destDir, preferredName);
  const resolvedSource = path.resolve(sourcePath);
  const dir = path.resolve(destDir);
  await fsp.mkdir(dir, { recursive: true });
  const baseName = preferredName?.trim() || path.basename(resolvedSource);
  const samePath = path.join(dir, baseName);
  if (path.resolve(samePath) === resolvedSource) return resolvedSource;
  const destName = uniqueFilename(dir, baseName, (candidate) => fs.existsSync(candidate));
  const dest = path.join(dir, destName);
  try {
    await fsp.rename(resolvedSource, dest);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'EXDEV' && code !== 'EPERM') throw error;
    await fsp.cp(resolvedSource, dest, { recursive: true });
    await fsp.rm(resolvedSource, { recursive: true, force: true });
  }
  return dest;
}

const ACTIVE_STATUSES = new Set<DownloadTask['status']>(['queued', 'probing', 'downloading', 'merging']);

/**
 * True when no task is still active or waiting, no paused/failed task remains, and at least
 * one task completed. Queued tasks scheduled for the future are ignored so a timed task
 * does not block sleep/shutdown automation.
 */
export function isAllTasksSettledForPower(
  tasks: Pick<DownloadTask, 'status' | 'scheduledAt'>[],
  now: number = Date.now(),
): boolean {
  if (tasks.length === 0) return false;
  let completed = 0;
  for (const task of tasks) {
    if (task.status === 'queued' && task.scheduledAt) {
      const at = Date.parse(task.scheduledAt);
      if (Number.isFinite(at) && at > now) continue;
    }
    if (ACTIVE_STATUSES.has(task.status)) return false;
    if (task.status === 'paused' || task.status === 'failed') return false;
    if (task.status === 'completed') completed += 1;
  }
  return completed > 0;
}