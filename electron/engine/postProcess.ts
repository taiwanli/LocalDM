/**
 * Safe post-download processing: zip extraction (zip-slip / symlink / size limited)
 * and ffmpeg transcoding. Pure Node helpers so smoke tests can exercise them.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Transform, Readable, pipeline } from 'node:stream';
import { spawn } from 'node:child_process';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { uniqueFilename } from '../../shared/url';
import { assertEnoughDiskSpace } from './postComplete';
import type { PostProcessStep } from '../../shared/types';

const pipelineAsync = promisify(pipeline);

export const EXTRACT_MAX_FILES = 2000;
export const EXTRACT_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_CENTRAL_DIRECTORY_BYTES = 32 * 1024 * 1024;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32Update(crc: number, buffer: Buffer): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < buffer.length; i += 1) {
    c = (CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8)) >>> 0;
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function isSupportedArchive(filePath: string): boolean {
  return /\.zip$/i.test(filePath);
}

function sanitizeArchiveBase(name: string): string {
  const withoutExt = name.replace(/\.zip$/i, '').replace(/[<>:"|?*\x00-\x1f]/g, '_').trim();
  return withoutExt.replace(/^\.+/, '').slice(0, 100) || 'archive';
}

export function resolveExtractDir(archivePath: string, configuredRoot?: string): string {
  const parent = configuredRoot && configuredRoot.trim()
    ? path.resolve(configuredRoot.trim())
    : path.dirname(path.resolve(archivePath));
  const parentDir = configuredRoot && configuredRoot.trim() ? parent : parent;
  const base = `${sanitizeArchiveBase(path.basename(archivePath))}.extracted`;
  // Callers must mkdir parent before probing uniqueFilename.
  const name = uniqueFilename(parentDir, base, (candidate) => fs.existsSync(candidate));
  return path.join(parentDir, name);
}

interface ZipEntry {
  name: string;
  flags: number;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  isDirectory: boolean;
  isSymlink: boolean;
}

function parseCentralDirectory(buf: Buffer): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let offset = 0;
  while (offset + 46 <= buf.length) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(offset + 8);
    const method = buf.readUInt16LE(offset + 10);
    const crc32 = buf.readUInt32LE(offset + 16);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const externalAttrs = buf.readUInt32LE(offset + 38);
    const localHeaderOffset = buf.readUInt32LE(offset + 42);
    if (offset + 46 + nameLen + extraLen + commentLen > buf.length) {
      throw new Error('[postProcess] ZIP 中央目录损坏（条目越界）');
    }
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString('utf8').replace(/\0/g, '');
    const unixMode = (externalAttrs >>> 16) & 0xffff;
    const fileType = unixMode & 0o170000;
    const isDirectory = name.endsWith('/') || name.endsWith('\\') || fileType === 0o040000;
    const isSymlink = fileType === 0o120000;
    entries.push({
      name,
      flags,
      method,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      isDirectory,
      isSymlink,
    });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Resolve one archive member inside root; throws on absolute/traversal paths. */
export function safeArchiveTarget(root: string, entryName: string): string | null {
  const normalized = entryName.replace(/\\/g, '/');
  if (!normalized || normalized.includes('\0')) throw new Error('[postProcess] ZIP 包含非法空文件名');
  if (/^[A-Za-z]:/.test(normalized) || normalized.startsWith('//')) {
    throw new Error(`[postProcess] ZIP 条目使用绝对路径或盘符：${entryName}`);
  }
  const parts = normalized.split('/').filter((part) => part && part !== '.');
  if (parts.some((part) => part === '..')) {
    throw new Error(`[postProcess] ZIP 条目包含目录穿越：${entryName}`);
  }
  if (!parts.length) return null;
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, ...parts);
  const rel = path.relative(resolvedRoot, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`[postProcess] ZIP 条目越出解压目录：${entryName}`);
  }
  return resolved;
}

function assertNoSymlinkAncestors(root: string, target: string): void {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  const parts = rel.split(path.sep).slice(0, -1);
  let current = path.resolve(root);
  for (const part of parts) {
    current = path.join(current, part);
    try {
      const st = fs.lstatSync(current);
      if (st.isSymbolicLink()) throw new Error('[postProcess] ZIP 目标路径包含符号链接目录');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break;
      throw error;
    }
  }
}

export interface ExtractZipOptions {
  /** Root folder under which a unique "<archive>.extracted" dir is created (default: archive folder). */
  destRootDir?: string;
  maxFiles?: number;
  maxTotalBytes?: number;
}

export interface ExtractZipResult {
  destDir: string;
  files: number;
  bytes: number;
}

async function readExactly(handle: fsp.FileHandle, length: number, position: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let readTotal = 0;
  while (readTotal < length) {
    const { bytesRead } = await handle.read(buffer, readTotal, length - readTotal, position + readTotal);
    if (bytesRead <= 0) throw new Error('[postProcess] ZIP 文件被截断');
    readTotal += bytesRead;
  }
  return buffer;
}

/** Safely extract a .zip with zip-slip, symlink, encryption, CRC and size/count guards. */
export async function extractZip(archivePath: string, options: ExtractZipOptions = {}): Promise<ExtractZipResult> {
  const resolvedArchive = path.resolve(archivePath);
  const stat = await fsp.stat(resolvedArchive).catch(() => null);
  if (!stat || !stat.isFile()) throw new Error('[postProcess] 压缩包不存在');
  const maxFiles = Math.max(1, Math.floor(options.maxFiles ?? EXTRACT_MAX_FILES));
  const maxTotalBytes = Math.max(1, Math.floor(options.maxTotalBytes ?? EXTRACT_MAX_TOTAL_BYTES));

  const fh = await fsp.open(resolvedArchive, 'r');
  let destDir = '';
  try {
    const tailLen = Math.min(stat.size, 65557);
    const tail = await readExactly(fh, tailLen, stat.size - tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i -= 1) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error('[postProcess] 不是有效的 ZIP（找不到中央目录）');
    const diskNo = tail.readUInt16LE(eocd + 4);
    const cdDisk = tail.readUInt16LE(eocd + 6);
    const totalEntries = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (diskNo !== 0 || cdDisk !== 0) throw new Error('[postProcess] 不支持分卷 ZIP');
    if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw new Error('[postProcess] 暂不支持 ZIP64 压缩包');
    }
    if (cdSize > MAX_CENTRAL_DIRECTORY_BYTES || cdOffset + cdSize > stat.size) {
      throw new Error('[postProcess] ZIP 中央目录大小异常');
    }
    const cdBuf = await readExactly(fh, cdSize, cdOffset);
    const entries = parseCentralDirectory(cdBuf);
    if (!entries.length) throw new Error('[postProcess] ZIP 中没有可解压文件');
    if (entries.length > maxFiles) {
      throw new Error(`[postProcess] ZIP 文件数 ${entries.length} 超过上限 ${maxFiles}`);
    }

    let totalBytes = 0;
    const seen = new Set<string>();
    for (const entry of entries) {
      if (entry.flags & 0x1) throw new Error(`[postProcess] 不支持加密 ZIP 条目：${entry.name}`);
      if (entry.isSymlink) throw new Error(`[postProcess] 拒绝解压符号链接条目：${entry.name}`);
      if (entry.isDirectory) continue;
      if (entry.method !== 0 && entry.method !== 8) {
        throw new Error(`[postProcess] 不支持的 ZIP 压缩方式 method=${entry.method}：${entry.name}`);
      }
      totalBytes += entry.uncompressedSize;
      if (!Number.isFinite(totalBytes) || totalBytes > maxTotalBytes) {
        throw new Error(`[postProcess] ZIP 解压后总大小超过上限（${maxTotalBytes} 字节）`);
      }
      const target = safeArchiveTarget(path.resolve(path.dirname(resolvedArchive), '__probe__'), entry.name);
      if (!target) continue;
      const key = target.toLowerCase();
      if (seen.has(key)) throw new Error(`[postProcess] ZIP 包含重复条目：${entry.name}`);
      seen.add(key);
    }

    const rootParent = options.destRootDir && options.destRootDir.trim()
      ? path.resolve(options.destRootDir.trim())
      : path.dirname(resolvedArchive);
    await fsp.mkdir(rootParent, { recursive: true });
    destDir = resolveExtractDir(resolvedArchive, rootParent);
    // The uniqueness probe above operates on rootParent; resolveExtractDir already joined it.
    await assertEnoughDiskSpace(path.join(destDir, 'placeholder'), totalBytes);
    await fsp.mkdir(destDir, { recursive: true });

    let files = 0;
    let writtenBytes = 0;
    for (const entry of entries) {
      const target = safeArchiveTarget(destDir, entry.name);
      if (!target) continue;
      if (entry.isDirectory) {
        await fsp.mkdir(target, { recursive: true });
        continue;
      }
      assertNoSymlinkAncestors(destDir, target);
      await fsp.mkdir(path.dirname(target), { recursive: true });

      const localHeader = await readExactly(fh, 30, entry.localHeaderOffset);
      if (localHeader.readUInt32LE(0) !== 0x04034b50) {
        throw new Error(`[postProcess] ZIP 本地文件头损坏：${entry.name}`);
      }
      const localNameLen = localHeader.readUInt16LE(26);
      const localExtraLen = localHeader.readUInt16LE(28);
      const dataStart = entry.localHeaderOffset + 30 + localNameLen + localExtraLen;
      if (dataStart + entry.compressedSize > stat.size) {
        throw new Error(`[postProcess] ZIP 条目数据越界：${entry.name}`);
      }

      let crc = 0;
      let entryWritten = 0;
      const meter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          entryWritten += chunk.length;
          writtenBytes += chunk.length;
          if (entryWritten > entry.uncompressedSize || writtenBytes > totalBytes) {
            callback(new Error(`[postProcess] ZIP 条目解压大小超出声明：${entry.name}`));
            return;
          }
          crc = crc32Update(crc, chunk);
          callback(null, chunk);
        },
      });
      const writeStream = fs.createWriteStream(target, { flags: 'wx' });
      if (entry.compressedSize === 0) {
        const src = Readable.from([]);
        if (entry.method === 8) {
          await pipelineAsync(src, zlib.createInflateRaw(), meter, writeStream);
        } else {
          await pipelineAsync(src, meter, writeStream);
        }
      } else {
        const src = fs.createReadStream(resolvedArchive, {
          start: dataStart,
          end: dataStart + entry.compressedSize - 1,
        });
        if (entry.method === 8) {
          await pipelineAsync(src, zlib.createInflateRaw(), meter, writeStream);
        } else {
          await pipelineAsync(src, meter, writeStream);
        }
      }
      if (entryWritten !== entry.uncompressedSize) {
        throw new Error(`[postProcess] ZIP 条目大小不符：${entry.name}`);
      }
      if ((crc >>> 0) !== (entry.crc32 >>> 0)) {
        throw new Error(`[postProcess] ZIP 条目 CRC 校验失败：${entry.name}`);
      }
      files += 1;
    }
    return { destDir, files, bytes: writtenBytes };
  } catch (error) {
    if (destDir) await fsp.rm(destDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

export const TRANSCODE_TARGETS = ['mp4', 'mp3', 'm4a'] as const;
export type TranscodeTarget = (typeof TRANSCODE_TARGETS)[number];

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.avi', '.mov', '.flv', '.webm', '.ts', '.m4v', '.wmv', '.mpg', '.mpeg', '.3gp']);
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.opus', '.wma']);

export function canTranscode(filePath: string, target: TranscodeTarget): boolean {
  const ext = path.extname(filePath).toLowerCase();
  if (target === 'mp4') return VIDEO_EXTS.has(ext);
  return VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext);
}

export function transcodeArgsFor(input: string, output: string, target: TranscodeTarget): string[] {
  const base = ['-y', '-hide_banner', '-loglevel', 'error', '-i', input];
  if (target === 'mp4') {
    return [...base, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', output];
  }
  if (target === 'mp3') {
    return [...base, '-vn', '-c:a', 'libmp3lame', '-q:a', '2', output];
  }
  return [...base, '-vn', '-c:a', 'aac', '-b:a', '192k', output];
}

export interface TranscodeOptions {
  timeoutMs?: number;
  ffmpegPath: string;
}

export async function transcodeFile(
  filePath: string,
  target: TranscodeTarget,
  options: TranscodeOptions,
): Promise<{ outputPath: string }> {
  const input = path.resolve(filePath);
  const stat = await fsp.stat(input).catch(() => null);
  if (!stat || !stat.isFile()) throw new Error('[postProcess] 转码输入文件不存在');
  if (!canTranscode(input, target)) throw new Error(`[postProcess] 文件类型不支持转码为 ${target}`);
  const ffmpeg = String(options.ffmpegPath || '').trim();
  if (!ffmpeg || !fs.existsSync(ffmpeg)) throw new Error('[postProcess] 未找到 ffmpeg，可跳过或安装内置工具');
  const dir = path.dirname(input);
  const base = path.basename(input, path.extname(input));
  const wanted = `${base}.converted.${target}`;
  const name = uniqueFilename(dir, wanted, (candidate) => fs.existsSync(candidate));
  const output = path.join(dir, name);
  const args = transcodeArgsFor(input, output, target);
  const timeoutMs = Math.max(1000, options.timeoutMs ?? 20 * 60 * 1000);
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      let settled = false;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        finish(new Error(`[postProcess] ffmpeg 转码超时（${Math.round(timeoutMs / 1000)}s）`));
      }, timeoutMs);
      timer.unref?.();
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-800);
      });
      child.on('error', (error) => finish(new Error(`[postProcess] ffmpeg 启动失败：${error.message}`)));
      child.on('close', (code) => {
        if (code === 0) finish();
        else finish(new Error(`[postProcess] ffmpeg 退出码 ${code}${stderr ? `：${stderr.trim().slice(-300)}` : ''}`));
      });
    });
  } catch (error) {
    await fsp.rm(output, { force: true }).catch(() => undefined);
    throw error;
  }
  const outStat = await fsp.stat(output).catch(() => null);
  if (!outStat || outStat.size <= 0) {
    await fsp.rm(output, { force: true }).catch(() => undefined);
    throw new Error('[postProcess] ffmpeg 未生成有效输出文件');
  }
  return { outputPath: output };
}

export interface PostProcessConfig {
  extractArchive: boolean;
  extractDir: string;
  transcodeEnabled: boolean;
  transcodeTarget: TranscodeTarget;
  ffmpegPath: string;
}

/** Run configured post-processing for a completed file and return step records + outputs. */
export async function runPostProcessing(
  filePath: string,
  config: PostProcessConfig,
): Promise<{ steps: PostProcessStep[]; derivedFiles: string[] }> {
  const steps: PostProcessStep[] = [];
  const derivedFiles: string[] = [];
  const now = (): string => new Date().toISOString();
  if (config.extractArchive) {
    if (isSupportedArchive(filePath)) {
      try {
        const result = await extractZip(filePath, config.extractDir ? { destRootDir: config.extractDir } : {});
        derivedFiles.push(result.destDir);
        steps.push({
          kind: 'extract',
          status: 'done',
          detail: `已安全解压 ${result.files} 个文件（${result.bytes} 字节）`,
          output: result.destDir,
          at: now(),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        steps.push({ kind: 'extract', status: 'error', detail: message, at: now() });
      }
    } else {
      steps.push({ kind: 'extract', status: 'skipped', detail: '不是受支持的 .zip 压缩包', at: now() });
    }
  }
  if (config.transcodeEnabled) {
    if (!canTranscode(filePath, config.transcodeTarget)) {
      steps.push({
        kind: 'transcode',
        status: 'skipped',
        detail: `文件类型不适合转为 ${config.transcodeTarget}`,
        at: now(),
      });
    } else {
      try {
        const result = await transcodeFile(filePath, config.transcodeTarget, { ffmpegPath: config.ffmpegPath });
        derivedFiles.push(result.outputPath);
        steps.push({
          kind: 'transcode',
          status: 'done',
          detail: `ffmpeg 已转为 ${config.transcodeTarget}`,
          output: result.outputPath,
          at: now(),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        steps.push({ kind: 'transcode', status: 'error', detail: message, at: now() });
      }
    }
  }
  return { steps, derivedFiles };
}