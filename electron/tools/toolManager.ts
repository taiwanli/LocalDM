/**
 * External tool manager: detects yt-dlp / ffmpeg / aria2c, downloads and installs them
 * into a writable per-user directory (userDataDir/bin).
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  TOOL_KINDS,
  TOOL_LABELS,
  TOOL_SETTINGS_KEYS,
  type ToolInfo,
  type ToolKind,
  type ToolProgress,
  type ToolSettingsKey,
  type ToolSource,
} from '../../shared/tools';

export type FetchLike = (
  input: string,
  init?: { redirect?: 'follow' | 'manual' | 'error'; signal?: AbortSignal },
) => Promise<Response>;

export interface ToolDefinition {
  kind: ToolKind;
  label: string;
  exeName: string;
  versionArgs: string[];
  versionRegex: RegExp;
  downloads: Array<{ url: string; archive: 'exe' | 'zip'; inner?: RegExp }>;
}

export const TOOL_DEFINITIONS: Record<ToolKind, ToolDefinition> = {
  'yt-dlp': {
    kind: 'yt-dlp',
    label: TOOL_LABELS['yt-dlp'],
    exeName: 'yt-dlp.exe',
    versionArgs: ['--version'],
    versionRegex: /\b(\d{4}\.\d{2}\.\d{2}(?:\.\d+)?)\b/,
    downloads: [
      {
        url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
        archive: 'exe',
      },
    ],
  },
  ffmpeg: {
    kind: 'ffmpeg',
    label: TOOL_LABELS.ffmpeg,
    exeName: 'ffmpeg.exe',
    versionArgs: ['-version'],
    versionRegex: /ffmpeg version\s+(\S+)/i,
    downloads: [
      {
        url: 'https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip',
        archive: 'zip',
        inner: /^ffmpeg\.exe$/i,
      },
    ],
  },
  aria2c: {
    kind: 'aria2c',
    label: TOOL_LABELS.aria2c,
    exeName: 'aria2c.exe',
    versionArgs: ['--version'],
    versionRegex: /aria2 version\s+(\S+)/i,
    downloads: [
      {
        url: 'https://github.com/aria2/aria2/releases/download/release-1.37.0/aria2-1.37.0-win-64bit-build1.zip',
        archive: 'zip',
        inner: /^aria2c\.exe$/i,
      },
    ],
  },
};

export interface ToolResolveOptions {
  appRoot: string;
  userDataDir: string;
  settings: { ytdlpPath: string; ffmpegPath: string; aria2cPath: string };
  resourcesPath?: string;
}

export interface ResolvedTool {
  path: string;
  source: ToolSource;
}

export function settingsKeyForTool(kind: ToolKind): ToolSettingsKey {
  return TOOL_SETTINGS_KEYS[kind];
}

/** Where downloaded tools are installed (writable even for packaged installs). */
export function managedBinDir(userDataDir: string): string {
  return path.join(userDataDir, 'bin');
}

/** Candidate executable paths in priority order. */
export function toolPathCandidates(kind: ToolKind, opts: ToolResolveOptions): string[] {
  const def = TOOL_DEFINITIONS[kind];
  const configured = String(opts.settings?.[TOOL_SETTINGS_KEYS[kind]] || '').trim();
  const resolvedResources =
    opts.resourcesPath ||
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ||
    '';
  const list = [
    configured,
    path.join(managedBinDir(opts.userDataDir), def.exeName),
    path.join(opts.appRoot, 'resources', 'bin', def.exeName),
    resolvedResources ? path.join(resolvedResources, 'bin', def.exeName) : '',
  ].filter((item): item is string => Boolean(item && item.trim()));
  return list;
}

export function resolveToolPath(kind: ToolKind, opts: ToolResolveOptions): ResolvedTool {
  const def = TOOL_DEFINITIONS[kind];
  const configured = String(opts.settings?.[TOOL_SETTINGS_KEYS[kind]] || '').trim();
  const managed = path.join(managedBinDir(opts.userDataDir), def.exeName);
  const resolvedResources =
    opts.resourcesPath ||
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ||
    '';
  const bundled = [
    path.join(opts.appRoot, 'resources', 'bin', def.exeName),
    resolvedResources ? path.join(resolvedResources, 'bin', def.exeName) : '',
  ].filter((item): item is string => Boolean(item && item.trim()));
  if (configured && fs.existsSync(configured)) return { path: configured, source: 'configured' };
  if (fs.existsSync(managed)) return { path: managed, source: 'managed' };
  const bundledHit = bundled.find((candidate) => fs.existsSync(candidate));
  if (bundledHit) return { path: bundledHit, source: 'bundled' };
  // Nothing found: report the configured path (so the user sees what is broken) or the managed target.
  return { path: configured || managed, source: 'missing' };
}

export function extractVersion(output: string, regex: RegExp): string | undefined {
  const match = regex.exec(output);
  if (!match) return undefined;
  return match[1] || match[0] || undefined;
}

/** Run a tool's version command and parse the first version-looking token. */
export function readToolVersion(
  exePath: string,
  args: string[],
  regex: RegExp,
  timeoutMs = 8000,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    let output = '';
    let timer: NodeJS.Timeout | null = null;
    const finish = (value: string | undefined): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(exePath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      resolve(undefined);
      return;
    }
    timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish(extractVersion(output, regex));
    }, timeoutMs);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (output.length < 64 * 1024) output += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (output.length < 64 * 1024) output += chunk.toString('utf8');
      // Some Windows builds write version banners to stderr; keep collecting.
    });
    child.on('error', () => finish(undefined));
    child.on('close', () => finish(extractVersion(output, regex)));
  });
}

/** Download a URL to destPath with progress callbacks; removes partial files on failure. */
export async function downloadFile(
  url: string,
  destPath: string,
  onProgress?: (received: number, total: number) => void,
  fetchImpl: FetchLike = fetch as unknown as FetchLike,
): Promise<void> {
  const res = await fetchImpl(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`下载失败 HTTP ${res.status}`);
  }
  if (!res.body) {
    throw new Error('下载失败：响应没有内容');
  }
  const total = Number(res.headers.get('content-length') || 0);
  await fsp.mkdir(path.dirname(destPath), { recursive: true });
  const out = fs.createWriteStream(destPath);
  const body = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
  let received = 0;
  body.on('data', (chunk: Buffer) => {
    received += chunk.length;
    onProgress?.(received, total);
  });
  try {
    await pipeline(body, out);
  } catch (error) {
    out.destroy();
    await fsp.rm(destPath, { force: true }).catch(() => undefined);
    throw error;
  }
  if (total > 0 && received !== total) {
    await fsp.rm(destPath, { force: true }).catch(() => undefined);
    throw new Error(`下载不完整：收到 ${received}/${total} 字节`);
  }
  onProgress?.(received, total || received);
}

function runCommand(command: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = '';
    let settled = false;
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const finish = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(output);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish(new Error(`${path.basename(command)} 超时（${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);
    const collect = (chunk: Buffer): void => {
      if (output.length < 8192) output += chunk.toString('utf8');
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (code === 0) finish(null);
      else finish(new Error(`${path.basename(command)} 退出码 ${code}: ${output.trim().slice(-200)}`));
    });
  });
}

/** Extract a zip archive into destDir using the platform's built-in tooling. */
export async function extractZip(zipPath: string, destDir: string): Promise<void> {
  await fsp.mkdir(destDir, { recursive: true });
  if (process.platform === 'win32') {
    // bsdtar ships with Windows 10 1803+ and reports failures via exit code.
    // Expand-Archive can exit 0 while silently skipping nested entries on some hosts.
    try {
      await runCommand('tar.exe', ['-xf', zipPath, '-C', destDir], 300_000);
      return;
    } catch {
      // Older Windows builds without tar.exe: fall back to .NET ZipFile with terminating errors.
      await fsp.rm(destDir, { recursive: true, force: true });
      await fsp.mkdir(destDir, { recursive: true });
    }
    const escapedZip = zipPath.replace(/'/g, "''");
    const escapedDest = destDir.replace(/'/g, "''");
    const script =
      `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; ` +
      `[System.IO.Compression.ZipFile]::ExtractToDirectory('${escapedZip}', '${escapedDest}')`;
    await runCommand(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      300_000,
    );
    return;
  }
  await runCommand('unzip', ['-o', zipPath, '-d', destDir], 300_000);
}

async function findFileRecursive(dir: string, matcher: RegExp): Promise<string | null> {
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await findFileRecursive(full, matcher);
      if (nested) return nested;
    } else if (entry.isFile() && matcher.test(entry.name)) {
      return full;
    }
  }
  return null;
}

async function replaceFile(from: string, to: string): Promise<void> {
  await fsp.rm(to, { force: true }).catch(() => undefined);
  await fsp.rename(from, to);
  await fsp.chmod(to, 0o755).catch(() => undefined);
}

export interface InstallToolOptions {
  destDir: string;
  fetchImpl?: FetchLike;
  onProgress?: (progress: ToolProgress) => void;
  /** Test hook: override definition (e.g. smaller archive or local URL). */
  definition?: ToolDefinition;
}

/**
 * Download and install one tool into destDir. Sources are tried in order; the first
 * executable that returns a version banner wins.
 */
export async function installTool(kind: ToolKind, options: InstallToolOptions): Promise<ToolInfo> {
  const def = options.definition || TOOL_DEFINITIONS[kind];
  const finalPath = path.join(options.destDir, def.exeName);
  await fsp.mkdir(options.destDir, { recursive: true });
  let lastError: unknown = null;
  for (const source of def.downloads) {
    const stamp = Date.now();
    const tmp = path.join(
      options.destDir,
      `.${def.exeName}.${stamp}.tmp${source.archive === 'zip' ? '.zip' : '.exe'}`,
    );
    try {
      options.onProgress?.({ kind, phase: 'download', percent: 0, message: '正在连接下载源…' });
      await downloadFile(
        source.url,
        tmp,
        (received, total) => {
          options.onProgress?.({
            kind,
            phase: 'download',
            percent: total > 0 ? Math.min(99, Math.floor((received / total) * 100)) : 0,
            receivedBytes: received,
            totalBytes: total,
          });
        },
        options.fetchImpl,
      );
      if (source.archive === 'exe') {
        await replaceFile(tmp, finalPath);
      } else {
        options.onProgress?.({ kind, phase: 'extract', message: '正在解压压缩包…' });
        const extractDir = path.join(options.destDir, `.extract-${kind}-${stamp}`);
        try {
          await extractZip(tmp, extractDir);
          const pattern = source.inner || new RegExp(`^${def.exeName.replace('.', '\\.')}$`, 'i');
          const found = await findFileRecursive(extractDir, pattern);
          if (!found) throw new Error(`压缩包中未找到 ${def.exeName}`);
          await replaceFile(found, finalPath);
        } finally {
          await fsp.rm(extractDir, { recursive: true, force: true }).catch(() => undefined);
        }
      }
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      options.onProgress?.({ kind, phase: 'verify', message: '正在校验可执行文件…' });
      const version = await readToolVersion(finalPath, def.versionArgs, def.versionRegex);
      if (!version) {
        await fsp.rm(finalPath, { force: true }).catch(() => undefined);
        throw new Error(`${def.exeName} 无法运行或未返回版本号（可能不是有效的 Windows 可执行文件）`);
      }
      options.onProgress?.({
        kind,
        phase: 'done',
        percent: 100,
        message: `已安装 ${def.label} ${version}`,
      });
      return {
        kind,
        label: def.label,
        path: finalPath,
        exists: true,
        version,
        source: 'managed',
      };
    } catch (error) {
      lastError = error;
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
    }
  }
  const message = lastError instanceof Error ? lastError.message : String(lastError);
  options.onProgress?.({ kind, phase: 'error', message });
  throw new Error(`安装 ${def.label} 失败：${message}`);
}

/** Detect all three tools and read their versions (in parallel). */
export async function listTools(opts: ToolResolveOptions): Promise<ToolInfo[]> {
  return Promise.all(
    TOOL_KINDS.map(async (kind): Promise<ToolInfo> => {
      const def = TOOL_DEFINITIONS[kind];
      const resolved = resolveToolPath(kind, opts);
      const exists = resolved.source !== 'missing';
      let version: string | undefined;
      let error: string | undefined;
      if (exists) {
        version = await readToolVersion(resolved.path, def.versionArgs, def.versionRegex);
        if (!version) error = '无法获取版本号（文件可能损坏）';
      }
      return {
        kind,
        label: def.label,
        path: resolved.path,
        exists,
        version,
        source: resolved.source,
        error,
      };
    }),
  );
}