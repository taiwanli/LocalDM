/**
 * FTP / FTPS / SFTP / WebDAV and multi-mirror downloads via a per-task aria2c process.
 * HTTP(S) mirrors also use this route so aria2 can fail over across all URIs.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { prepareProtocolSource, type ProtocolSource } from '../../shared/url';
import { parseAria2ProgressLine, type TorrentProgress } from './torrentEngine';

export type ProtocolDownloadStatus = 'starting' | 'downloading' | 'completed' | 'failed' | 'paused';

export interface ProtocolDownloadCallbacks {
  onProgress: (progress: TorrentProgress) => void;
  onStatus: (status: ProtocolDownloadStatus, error?: string) => void;
  onOutputFile?: (filePath: string) => void;
  onLog?: (line: string) => void;
}

export interface ProtocolDownloadOptions {
  taskId: string;
  saveDir: string;
  /** Primary URL first, then validated mirror URLs. */
  sources: string[];
  /** Exact output filename relative to saveDir. */
  filename?: string;
  limitRateBps?: number;
  proxy?: string;
  /** Optional HTTP headers (Cookie/Referer/User-Agent) forwarded to aria2 for HTTP(S) sources. */
  headers?: Record<string, string>;
}

export function buildProtocolAria2Args(options: {
  saveDir: string;
  sources: ProtocolSource[];
  filename?: string;
  limitRateBps?: number;
  proxy?: string;
  headers?: Record<string, string>;
}): string[] {
  const args = [
    '--continue=true',
    '--console-log-level=warn',
    '--summary-interval=1',
    '--auto-file-renaming=false',
    '--allow-overwrite=true',
    '--file-allocation=none',
    '--async-dns=true',
    `--dir=${options.saveDir}`,
    '--max-download-limit=' +
      (options.limitRateBps && options.limitRateBps > 0
        ? String(Math.floor(options.limitRateBps))
        : '0'),
  ];
  if (options.filename) args.push(`--out=${options.filename}`);
  const proxy = (options.proxy || '').trim();
  if (proxy) args.push(`--all-proxy=${proxy}`);
  // aria2 keeps only the last occurrence of user/pass options; apply the first credential pair.
  const withAuth = options.sources.find((item) => item.user || item.password);
  if (withAuth) {
    const baseProto = withAuth.protocol.replace(':', '');
    const isHttp = baseProto === 'http' || baseProto === 'https' || baseProto === 'webdav' || baseProto === 'webdavs';
    if (isHttp) {
      if (withAuth.user) args.push(`--http-user=${withAuth.user}`);
      if (withAuth.password) args.push(`--http-passwd=${withAuth.password}`);
    } else {
      if (withAuth.user) args.push(`--ftp-user=${withAuth.user}`);
      if (withAuth.password) args.push(`--ftp-passwd=${withAuth.password}`);
    }
  }
  for (const [key, rawValue] of Object.entries(options.headers || {})) {
    const name = key.trim();
    const value = String(rawValue).replace(/[\r\n]+/g, ' ').trim();
    if (!/^[A-Za-z0-9-]+$/.test(name) || !value) continue;
    args.push(`--header=${name}: ${value}`);
  }
  for (const source of options.sources) args.push(source.uri);
  return args;
}

export class ProtocolEngine {
  private active = new Map<string, ChildProcessWithoutNullStreams>();
  private paused = new Set<string>();
  private aria2cPath: string;

  constructor(aria2cPath: string) {
    this.aria2cPath = aria2cPath;
  }

  updatePath(next: string): void {
    this.aria2cPath = next;
  }

  get path(): string {
    return this.aria2cPath;
  }

  isRunning(taskId: string): boolean {
    return this.active.has(taskId);
  }

  isPaused(taskId: string): boolean {
    return this.paused.has(taskId);
  }

  pause(taskId: string): void {
    this.paused.add(taskId);
    this.active.get(taskId)?.kill();
  }

  cancel(taskId: string): void {
    this.paused.delete(taskId);
    this.active.get(taskId)?.kill();
  }

  shutdown(): void {
    for (const child of this.active.values()) {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
    }
    this.active.clear();
    this.paused.clear();
  }

  async download(
    options: ProtocolDownloadOptions,
    callbacks: ProtocolDownloadCallbacks,
  ): Promise<void> {
    if (!options.sources.length) throw new Error('[ProtocolEngine] no source URL');
    const prepared = options.sources.map((item) => prepareProtocolSource(item));
    const args = buildProtocolAria2Args({
      saveDir: options.saveDir,
      sources: prepared,
      filename: options.filename,
      limitRateBps: options.limitRateBps,
      proxy: options.proxy,
      headers: options.headers,
    });
    callbacks.onStatus('starting');
    const child = spawn(this.aria2cPath, args, {
      windowsHide: true,
      cwd: options.saveDir,
      env: { ...process.env },
    });
    this.active.set(options.taskId, child);
    this.paused.delete(options.taskId);
    callbacks.onStatus('downloading');
    let stderrTail = '';
    let lastProgress: TorrentProgress | null = null;
    let spawnError: Error | null = null;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (ok: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        this.active.delete(options.taskId);
        const wasPaused = this.paused.has(options.taskId);
        if (wasPaused) {
          callbacks.onStatus('paused');
          resolve();
          return;
        }
        if (ok) {
          if (options.filename) {
            callbacks.onOutputFile?.(path.join(options.saveDir, options.filename));
          }
          if (lastProgress) {
            callbacks.onProgress({
              ...lastProgress,
              doneBytes: lastProgress.totalBytes || lastProgress.doneBytes,
              speedBps: 0,
            });
          }
          callbacks.onStatus('completed');
          resolve();
        } else {
          callbacks.onStatus('failed', error);
          reject(new Error(error || '[ProtocolEngine] aria2 download failed'));
        }
      };

      child.stdout.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        callbacks.onLog?.(text.trim());
        for (const line of text.split(/\r?\n/)) {
          const progress = parseAria2ProgressLine(line);
          if (progress) {
            lastProgress = progress;
            callbacks.onProgress(progress);
          }
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        stderrTail = (stderrTail + text).slice(-64 * 1024);
        callbacks.onLog?.(text.trim());
      });
      child.on('error', (error) => {
        spawnError = error;
        const code = (error as NodeJS.ErrnoException).code;
        const message =
          code === 'ENOENT'
            ? `未找到 aria2c（${this.aria2cPath}）。FTP/SFTP/WebDAV 与镜像回退需要 aria2c，请在设置 → 进阶安装 aria2c 或修正路径。`
            : error.message;
        finish(false, message);
      });
      child.on('close', (code, signal) => {
        if (spawnError) return;
        if (code === 0) finish(true);
        else finish(false, stderrTail.trim().slice(-400) || `aria2c exit code=${code} signal=${signal || ''}`);
      });
    });
  }
}

export function isProtocolDownloadUrl(raw: string): boolean {
  try {
    const protocol = new URL(raw.trim()).protocol.toLowerCase();
    return ['ftp:', 'ftps:', 'sftp:', 'webdav:', 'webdavs:'].includes(protocol);
  } catch {
    return false;
  }
}