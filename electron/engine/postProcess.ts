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
import type { PostProcessStep, TranscodeHardwareMode, TranscodeTarget } from '../../shared/types';
import {
  isHardwareEncoder,
  isVideoTranscodeTarget,
  parseEncoderList,
  parseFfmpegDuration,
  parseFfmpegProgressLine,
  percentFromOutTime,
  pickVideoEncoder,
  transcodeOutputBaseName,
  type DetectedEncoders,
  type VideoEncoder,
} from '../../shared/mediaPresets';

export type { TranscodeTarget };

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

export const TRANSCODE_TARGETS = ['mp4', 'mp4-h265', 'mp4-720p', 'mp4-1080p', 'mp3', 'm4a'] as const;

const VIDEO_EXTS = new Set(['.mp4', '.mkv', '.avi', '.mov', '.flv', '.webm', '.ts', '.m4v', '.wmv', '.mpg', '.mpeg', '.3gp']);
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.opus', '.wma']);

export function canTranscode(filePath: string, target: TranscodeTarget): boolean {
  const ext = path.extname(filePath).toLowerCase();
  if (isVideoTranscodeTarget(target)) return VIDEO_EXTS.has(ext);
  return VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext);
}

export function transcodeArgsFor(
  input: string,
  output: string,
  target: TranscodeTarget,
  encoder?: VideoEncoder,
): string[] {
  const base = ['-y', '-hide_banner', '-loglevel', 'error', '-i', input];
  if (target === 'mp3') {
    return [...base, '-vn', '-c:a', 'libmp3lame', '-q:a', '2', output];
  }
  if (target === 'm4a') {
    return [...base, '-vn', '-c:a', 'aac', '-b:a', '192k', output];
  }
  const chosen: VideoEncoder = encoder ?? pickVideoEncoder(target, null, 'off');
  const filters: string[] = [];
  if (target === 'mp4-720p') filters.push('scale=-2:720:flags=bicubic');
  if (target === 'mp4-1080p') filters.push('scale=-2:1080:flags=bicubic');
  let videoArgs: string[];
  switch (chosen) {
    case 'libx265':
      videoArgs = ['-c:v', 'libx265', '-preset', 'fast', '-crf', '28', '-tag:v', 'hvc1'];
      break;
    case 'h264_nvenc':
      videoArgs = ['-c:v', 'h264_nvenc', '-preset', 'p4', '-cq', '23', '-b:v', '0'];
      break;
    case 'hevc_nvenc':
      videoArgs = ['-c:v', 'hevc_nvenc', '-preset', 'p4', '-cq', '28', '-b:v', '0', '-tag:v', 'hvc1'];
      break;
    case 'h264_qsv':
      videoArgs = ['-c:v', 'h264_qsv', '-global_quality', '23'];
      break;
    case 'hevc_qsv':
      videoArgs = ['-c:v', 'hevc_qsv', '-global_quality', '28', '-tag:v', 'hvc1'];
      break;
    case 'h264_amf':
      videoArgs = ['-c:v', 'h264_amf', '-qp_i', '23', '-qp_p', '23'];
      break;
    case 'hevc_amf':
      videoArgs = ['-c:v', 'hevc_amf', '-qp_i', '28', '-qp_p', '28', '-tag:v', 'hvc1'];
      break;
    case 'libx264':
    default:
      videoArgs = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23'];
      break;
  }
  return [
    ...base,
    ...(filters.length ? ['-vf', filters.join(',')] : []),
    ...videoArgs,
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    output,
  ];
}

/** Detect available hardware H.264/H.265 encoders by asking ffmpeg for its encoder list. */
export async function detectHardwareEncoders(ffmpegPath: string): Promise<DetectedEncoders> {
  const ffmpeg = String(ffmpegPath || '').trim();
  if (!ffmpeg || !fs.existsSync(ffmpeg)) return { h264: [], h265: [] };
  return new Promise((resolve) => {
    let settled = false;
    let output = '';
    const finish = (value: DetectedEncoders): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(ffmpeg, ['-hide_banner', '-encoders'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      resolve({ h264: [], h265: [] });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish({ h264: [], h265: [] });
    }, 5000);
    timer.unref?.();
    const collect = (chunk: Buffer): void => {
      if (output.length < 512 * 1024) output += chunk.toString('utf8');
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    child.on('error', () => finish({ h264: [], h265: [] }));
    child.on('close', () => finish(parseEncoderList(output)));
  });
}

export interface TranscodeOptions {
  timeoutMs?: number;
  ffmpegPath: string;
  hardware?: TranscodeHardwareMode;
  /** Pre-detected encoders; when omitted and hardware != off, ffmpeg is probed once. */
  availableEncoders?: DetectedEncoders | null;
  onProgress?: (percent: number, detail: string) => void;
  signal?: AbortSignal;
  /** Test seam: inject a fake child process instead of spawning ffmpeg. */
  spawnImpl?: typeof spawn;
}

export interface TranscodeResult {
  outputPath: string;
  encoder: string;
  hardware: boolean;
}

interface SpawnedLike {
  stdout?: NodeJS.ReadableStream | null;
  stderr?: NodeJS.ReadableStream | null;
  kill: (signal?: NodeJS.Signals | number) => boolean;
  on: (event: string, listener: (...args: unknown[]) => void) => unknown;
}

function abortReason(): Error {
  const error = new Error('[postProcess] 转码已取消');
  error.name = 'AbortError';
  return error;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export async function transcodeFile(
  filePath: string,
  target: TranscodeTarget,
  options: TranscodeOptions,
): Promise<TranscodeResult> {
  const input = path.resolve(filePath);
  const stat = await fsp.stat(input).catch(() => null);
  if (!stat || !stat.isFile()) throw new Error('[postProcess] 转码输入文件不存在');
  if (!canTranscode(input, target)) throw new Error(`[postProcess] 文件类型不支持转码为 ${target}`);
  const ffmpeg = String(options.ffmpegPath || '').trim();
  if (!ffmpeg || !fs.existsSync(ffmpeg)) throw new Error('[postProcess] 未找到 ffmpeg，可跳过或安装内置工具');
  if (options.signal?.aborted) throw abortReason();
  const dir = path.dirname(input);
  const wanted = transcodeOutputBaseName(input, target);
  const name = uniqueFilename(dir, wanted, (candidate) => fs.existsSync(candidate));
  const output = path.join(dir, name);

  let encoder: VideoEncoder | 'aac' | 'libmp3lame' = 'aac';
  if (isVideoTranscodeTarget(target)) {
    let detected = options.availableEncoders ?? null;
    if (!detected && (options.hardware ?? 'auto') !== 'off') {
      detected = await detectHardwareEncoders(ffmpeg);
    }
    encoder = pickVideoEncoder(target, detected, options.hardware ?? 'auto');
  } else if (target === 'mp3') {
    encoder = 'libmp3lame';
  }
  const baseArgs = transcodeArgsFor(
    input,
    output,
    target,
    isVideoTranscodeTarget(target) ? (encoder as VideoEncoder) : undefined,
  );
  // Keep -loglevel info in the real invocation so Duration can be parsed for progress.
  const loggedArgs = baseArgs.map((arg, index) =>
    arg === 'error' && baseArgs[index - 1] === '-loglevel' ? 'info' : arg,
  );
  const args = [
    ...loggedArgs.slice(0, -1),
    '-progress',
    'pipe:1',
    '-nostats',
    loggedArgs[loggedArgs.length - 1],
  ];

  const timeoutMs = Math.max(1000, options.timeoutMs ?? 20 * 60 * 1000);
  const spawnFn = (options.spawnImpl || spawn) as unknown as (
    command: string,
    args: string[],
    opts: { windowsHide?: boolean; stdio: Array<'ignore' | 'pipe'> },
  ) => SpawnedLike;
  try {
    await new Promise<void>((resolve, reject) => {
      let child: SpawnedLike;
      try {
        child = spawnFn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (error) {
        reject(new Error(`[postProcess] ffmpeg 启动失败：${error instanceof Error ? error.message : String(error)}`));
        return;
      }
      let stderr = '';
      let stdoutBuf = '';
      let durationSec: number | null = null;
      let lastPercent = 0;
      let lastReportAt = 0;
      let settled = false;
      const report = (percent: number, detail: string, force = false): void => {
        const clamped = Math.max(0, Math.min(100, Math.round(percent * 10) / 10));
        const now = Date.now();
        if (!force && clamped <= lastPercent && now - lastReportAt < 250) return;
        if (!force && clamped - lastPercent < 0.5 && now - lastReportAt < 250) return;
        lastPercent = Math.max(lastPercent, clamped);
        lastReportAt = now;
        try {
          options.onProgress?.(clamped, detail);
        } catch {
          /* progress callback errors must not break ffmpeg */
        }
      };
      const onAbort = (): void => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
        finish(abortReason());
      };
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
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
      options.signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout?.on('data', (raw: unknown) => {
        stdoutBuf += Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
        let index = stdoutBuf.indexOf('\n');
        while (index >= 0) {
          const line = stdoutBuf.slice(0, index);
          stdoutBuf = stdoutBuf.slice(index + 1);
          const update = parseFfmpegProgressLine(line);
          if (update?.ended) {
            report(100, '转码完成', true);
          } else if (update && update.outTimeSec !== undefined) {
            if (durationSec) {
              report(percentFromOutTime(update.outTimeSec, durationSec), '正在转码');
            }
          }
          index = stdoutBuf.indexOf('\n');
        }
      });
      child.stderr?.on('data', (raw: unknown) => {
        const chunk = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
        stderr = (stderr + chunk).slice(-8000);
        if (durationSec === null) durationSec = parseFfmpegDuration(stderr);
      });
      child.on('error', (raw: unknown) => {
        const error = raw instanceof Error ? raw : new Error(String(raw));
        finish(new Error(`[postProcess] ffmpeg 启动失败：${error.message}`));
      });
      child.on('close', (rawCode: unknown) => {
        const code = typeof rawCode === 'number' ? rawCode : Number(rawCode);
        if (code === 0) {
          report(100, '转码完成', true);
          finish();
        } else {
          finish(new Error(`[postProcess] ffmpeg 退出码 ${code}${stderr ? `：${stderr.trim().slice(-300)}` : ''}`));
        }
      });
      report(0, '正在转码', true);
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
  return { outputPath: output, encoder, hardware: isHardwareEncoder(encoder) };
}

export interface PostProcessConfig {
  extractArchive: boolean;
  extractDir: string;
  transcodeEnabled: boolean;
  transcodeTarget: TranscodeTarget;
  ffmpegPath: string;
  transcodeHardware?: TranscodeHardwareMode;
  availableEncoders?: DetectedEncoders | null;
  onProgress?: (percent: number, detail: string) => void;
  signal?: AbortSignal;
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
        const result = await transcodeFile(filePath, config.transcodeTarget, {
          ffmpegPath: config.ffmpegPath,
          hardware: config.transcodeHardware,
          availableEncoders: config.availableEncoders,
          onProgress: config.onProgress,
          signal: config.signal,
        });
        derivedFiles.push(result.outputPath);
        steps.push({
          kind: 'transcode',
          status: 'done',
          detail: `ffmpeg 已转为 ${config.transcodeTarget}（${result.encoder}${result.hardware ? ' 硬件加速' : ''}）`,
          output: result.outputPath,
          hardware: result.encoder,
          percent: 100,
          at: now(),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (isAbortError(error)) {
          steps.push({ kind: 'transcode', status: 'cancelled', detail: message, at: now() });
        } else {
          steps.push({ kind: 'transcode', status: 'error', detail: message, at: now() });
        }
      }
    }
  }
  return { steps, derivedFiles };
}