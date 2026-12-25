/**
 * yt-dlp / ffmpeg subprocess bridge.
 * Hosts must not scrape normal yt-dlp stdout — use --progress-template only.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

import type { MediaAudioFormat, MediaQuality } from '../../shared/types';
import {
  buildMediaExtraArgs,
  cookieBrowserArgs,
  normalizeDownloadUrl,
  parsePlaylistJson,
  type PlaylistInfo,
} from '../../shared/media';
import { assertEnoughDiskSpace } from './postComplete';

export interface MediaFormatInfo {
  formatId: string;
  note: string;
  height?: number;
  acodec?: string;
  vcodec?: string;
  ext?: string;
}

export interface MediaResolveResult {
  title: string;
  webpageUrl?: string;
  duration?: number;
  formats: MediaFormatInfo[];
  /** Recommended best video+audio format id expression for yt-dlp -f. */
  suggestedFormat: string;
}

export interface MediaProgress {
  doneBytes: number;
  totalBytes: number;
  speedBps: number;
  etaSeconds: number | null;
}

export interface MediaDownloadCallbacks {
  onProgress: (progress: MediaProgress) => void;
  onStatus: (status: 'resolving' | 'downloading' | 'merging' | 'completed' | 'failed' | 'paused', error?: string) => void;
  onOutputFile?: (filePath: string) => void;
}

export interface MediaDownloadOptions {
  formatId?: string;
  quality?: MediaQuality;
  saveDir: string;
  outputTemplate?: string;
  headers?: Record<string, string>;
  audioOnly?: boolean;
  /** Bytes/s; applied as yt-dlp --limit-rate. 0 = unlimited. */
  limitRateBps?: number;
  /** HTTP(S) proxy URL for yt-dlp; empty/undefined = no --proxy flag. */
  proxy?: string;
  /** chrome/edge/firefox for --cookies-from-browser on cookie-sensitive hosts */
  cookieBrowser?: string;
  /** Netscape cookies.txt for yt-dlp --cookies */
  cookieFile?: string;
  /** Download/embed subtitles, thumbnail and optional audio conversion. */
  subtitles?: boolean;
  thumbnail?: boolean;
  audioFormat?: MediaAudioFormat;
}

const PROGRESS_TEMPLATE =
  'download:%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s';

export function isStreamUrl(url: string): boolean {
  return /\.(m3u8|mpd)(\?|$)/i.test(url) || /\/hls\//i.test(url);
}

export function formatExpressionForQuality(quality: MediaQuality | undefined): string {
  switch (quality) {
    case 'audio':
      return 'bestaudio/best';
    case '2160':
      return 'bv*[height<=2160]+ba/b[height<=2160]/b';
    case '1440':
      return 'bv*[height<=1440]+ba/b[height<=1440]/b';
    case '1080':
      return 'bv*[height<=1080]+ba/b[height<=1080]/b';
    case '720':
      return 'bv*[height<=720]+ba/b[height<=720]/b';
    case '480':
      return 'bv*[height<=480]+ba/b[height<=480]/b';
    case 'best':
    default:
      return 'bv*+ba/b';
  }
}

/** yt-dlp --limit-rate accepts a bare byte count; 0/undefined means no flag. */
export function limitRateArg(limitBps: number | undefined): string | undefined {
  if (!limitBps || limitBps <= 0 || !Number.isFinite(limitBps)) return undefined;
  return String(Math.floor(limitBps));
}

/** Effective media throttle: task limit wins if set, else global; min if both. */
export function effectiveMediaLimitBps(
  taskLimitBps: number | undefined,
  globalLimitBps: number | undefined,
): number {
  const taskLimit = taskLimitBps && taskLimitBps > 0 ? Math.floor(taskLimitBps) : 0;
  const globalLimit = globalLimitBps && globalLimitBps > 0 ? Math.floor(globalLimitBps) : 0;
  if (taskLimit && globalLimit) return Math.min(taskLimit, globalLimit);
  return taskLimit || globalLimit || 0;
}

function packagedBinDir(appRoot: string): string {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  return resourcesPath ? path.join(resourcesPath, 'bin') : path.join(appRoot, 'resources/bin');
}

export function defaultYtdlpPath(appRoot: string, configured?: string): string {
  const resourceBin = packagedBinDir(appRoot);
  const candidates = [
    configured,
    path.join(appRoot, 'resources/bin/yt-dlp.exe'),
    path.join(appRoot, 'resources/bin/yt-dlp'),
    path.join(resourceBin, 'yt-dlp.exe'),
    path.join(resourceBin, 'yt-dlp'),
  ].filter((item): item is string => Boolean(item && item.trim()));
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return (
    candidates[0] ?? path.join(appRoot, 'resources/bin/yt-dlp.exe')
  );
}

export function defaultFfmpegPath(appRoot: string, configured?: string): string {
  const resourceBin = packagedBinDir(appRoot);
  const candidates = [
    configured,
    path.join(appRoot, 'resources/bin/ffmpeg.exe'),
    path.join(appRoot, 'resources/bin/ffmpeg'),
    path.join(resourceBin, 'ffmpeg.exe'),
    path.join(resourceBin, 'ffmpeg'),
  ].filter((item): item is string => Boolean(item && item.trim()));
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return (
    candidates[0] ?? path.join(appRoot, 'resources/bin/ffmpeg.exe')
  );
}

export function mediaToolStatus(ytdlpPath: string, ffmpegPath: string): {
  ytdlpAvailable: boolean;
  ffmpegAvailable: boolean;
} {
  return {
    ytdlpAvailable: fs.existsSync(ytdlpPath),
    ffmpegAvailable: fs.existsSync(ffmpegPath),
  };
}

function parseNumber(raw: string | undefined): number | null {
  if (raw == null || raw === 'NA' || raw === 'None' || raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

export function parseProgressTemplateLine(line: string): MediaProgress | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('download:')) return null;
  const parts = trimmed.slice('download:'.length).split('|');
  if (parts.length < 5) return null;
  const downloaded = parseNumber(parts[0]) ?? 0;
  const total = parseNumber(parts[1]) ?? parseNumber(parts[2]) ?? 0;
  const speed = parseNumber(parts[3]) ?? 0;
  const eta = parseNumber(parts[4]);
  return {
    doneBytes: downloaded,
    totalBytes: total,
    speedBps: speed,
    etaSeconds: eta,
  };
}

function buildEnv(): NodeJS.ProcessEnv {
  return { ...process.env };
}

/** 星愿浏览器 (Twinkstar) Chromium User Data root. */
export function resolveTwinkstarUserData(): string | undefined {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'Twinkstar', 'User Data'),
    path.join(process.env.LOCALAPPDATA || '', 'Twinkstar Browser', 'User Data'),
    path.join(process.env.APPDATA || '', 'Twinkstar', 'User Data'),
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(path.join(dir, 'Local State'))) return dir;
  }
  return undefined;
}

export class MediaEngine {
  private active = new Map<string, ChildProcessWithoutNullStreams>();
  private killIntent = new Set<string>();
  private proxy?: string;
  private cookieBrowser?: string;
  private cookieFile?: string;

  constructor(
    private ytdlpPath: string,
    private ffmpegPath: string,
  ) {}

  updatePaths(ytdlpPath: string, ffmpegPath: string): void {
    this.ytdlpPath = ytdlpPath;
    this.ffmpegPath = ffmpegPath;
  }

  setProxy(proxy: string | undefined): void {
    const value = (proxy || '').trim();
    this.proxy = value || undefined;
  }

  setCookieBrowser(browser: string | undefined): void {
    this.cookieBrowser = (browser || '').trim() || undefined;
  }

  setCookieFile(file: string | undefined): void {
    this.cookieFile = (file || '').trim() || undefined;
  }

  get paths() {
    return { ytdlp: this.ytdlpPath, ffmpeg: this.ffmpegPath };
  }

  isRunning(taskId: string): boolean {
    return this.active.has(taskId);
  }

  async resolve(pageUrl: string, headers?: Record<string, string>): Promise<MediaResolveResult> {
    if (!fs.existsSync(this.ytdlpPath)) {
      throw new Error(`[MediaEngine] yt-dlp not found: ${this.ytdlpPath}`);
    }
    const normalized = normalizeDownloadUrl(pageUrl);
    const args = ['--no-warnings', '--no-playlist', '-J', normalized];
    const headerArgs = this.headerArgs(headers);
    const proxyArgs = this.proxyArgs();
    const cookieArgs = this.cookieArgsFor(normalized);
    const json = await this.execCapture([proxyArgs, cookieArgs, headerArgs, args].flat());
    let data: {
      title?: string;
      webpage_url?: string;
      duration?: number;
      formats?: Array<{
        format_id?: string;
        format_note?: string;
        height?: number;
        acodec?: string;
        vcodec?: string;
        ext?: string;
      }>;
    };
    try {
      data = JSON.parse(json) as typeof data;
    } catch {
      throw new Error('[MediaEngine] yt-dlp -J returned invalid JSON');
    }
    const formats: MediaFormatInfo[] = (data.formats ?? [])
      .filter((item) => item.format_id)
      .map((item) => ({
        formatId: String(item.format_id),
        note: item.format_note || item.ext || '',
        height: item.height,
        acodec: item.acodec,
        vcodec: item.vcodec,
        ext: item.ext,
      }));
    return {
      title: data.title || pageUrl,
      webpageUrl: data.webpage_url,
      duration: data.duration,
      formats,
      suggestedFormat: 'bv*+ba/b',
    };
  }

  /**
   * Probe a URL with `--flat-playlist` so playlists/collections expose their entries.
   * Returns entries only; single videos produce an empty list.
   */
  async probePlaylist(pageUrl: string, headers?: Record<string, string>): Promise<PlaylistInfo> {
    if (!fs.existsSync(this.ytdlpPath)) {
      throw new Error(`[MediaEngine] yt-dlp not found: ${this.ytdlpPath}`);
    }
    const normalized = normalizeDownloadUrl(pageUrl);
    const args = [
      ...this.proxyArgs(),
      ...this.cookieArgsFor(normalized),
      ...this.headerArgs(headers),
      '--no-warnings',
      '--flat-playlist',
      '-J',
      normalized,
    ];
    const json = await this.execCapture(args, 60_000);
    try {
      return parsePlaylistJson(JSON.parse(json));
    } catch {
      throw new Error('[MediaEngine] yt-dlp 播放列表解析返回了无效 JSON');
    }
  }

  private headerArgs(headers?: Record<string, string>): string[] {
    const args: string[] = [];
    if (!headers) return args;
    for (const [key, value] of Object.entries(headers)) {
      if (!value) continue;
      const name = key.toLowerCase();
      if (name === 'cookie' || name === 'authorization' || name === 'user-agent' || name === 'referer') {
        args.push('--add-header', `${key}:${value}`);
      }
    }
    return args;
  }

  private proxyArgs(override?: string): string[] {
    const value = ((override ?? this.proxy) || '').trim();
    if (!value) return [];
    return ['--proxy', value];
  }

  private cookieArgsFor(url: string, override?: string, cookieFile?: string): string[] {
    let browser = (override ?? this.cookieBrowser ?? '').trim();
    if (/^twinkstar$/i.test(browser)) {
      const userData = resolveTwinkstarUserData();
      // yt-dlp accepts chrome:<User Data path> for Chromium forks (星愿浏览器 / Twinkstar)
      browser = userData ? `chrome:${userData}` : '';
    }
    const args = cookieBrowserArgs(browser, url);
    const file = ((cookieFile ?? this.cookieFile) || '').trim();
    if (file && fs.existsSync(file)) {
      args.push('--cookies', file);
    }
    return args;
  }

  private async execCapture(args: string[], timeoutMs = 90_000): Promise<string> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let timedOut = false;
      const child = spawn(this.ytdlpPath, args, {
        windowsHide: true,
        env: buildEnv(),
      });
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      }, timeoutMs);
      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        if (stdout.length > 8 * 1024 * 1024) child.kill();
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
        if (stderr.length > 1024 * 1024) stderr = stderr.slice(-1024 * 1024);
      });
      child.on('error', (error) => finish(() => reject(error)));
      child.on('close', (code) => {
        if (timedOut) {
          finish(() => reject(new Error(`[MediaEngine] yt-dlp timed out after ${timeoutMs}ms`)));
          return;
        }
        if (code === 0) finish(() => resolve(stdout));
        else finish(() => reject(new Error(`[MediaEngine] yt-dlp exit=${code} ${stderr.slice(-400)}`)));
      });
    });
  }

  pause(taskId: string): void {
    const child = this.active.get(taskId);
    if (!child) return;
    this.killIntent.add(taskId);
    child.kill();
  }

  cancel(taskId: string): void {
    const child = this.active.get(taskId);
    if (!child) return;
    this.killIntent.add(taskId);
    child.kill();
  }

  async download(
    taskId: string,
    pageUrl: string,
    options: MediaDownloadOptions,
    callbacks: MediaDownloadCallbacks,
  ): Promise<void> {
    if (this.active.has(taskId)) {
      throw new Error(`[MediaEngine] task already running id=${taskId}`);
    }
    if (!fs.existsSync(this.ytdlpPath)) {
      throw new Error(`[MediaEngine] yt-dlp not found: ${this.ytdlpPath}`);
    }
    await fsp.mkdir(options.saveDir, { recursive: true });
    const normalizedUrl = normalizeDownloadUrl(pageUrl);
    const outputTemplate =
      options.outputTemplate || path.join(options.saveDir, '%(title).200B [%(id)s].%(ext)s');
    const format = options.audioOnly
      ? 'bestaudio/best'
      : options.formatId || formatExpressionForQuality(options.quality);
    const args = [
      '--no-warnings',
      '--no-playlist',
      '--newline',
      '--progress-template',
      PROGRESS_TEMPLATE,
      '--continue',
      '-f',
      format,
      '-o',
      outputTemplate,
    ];
    const rate = limitRateArg(options.limitRateBps);
    if (rate) {
      args.push('--limit-rate', rate);
    }
    const hasFfmpeg = fs.existsSync(this.ffmpegPath);
    args.push(...this.proxyArgs(options.proxy));
    if (hasFfmpeg) {
      args.push('--ffmpeg-location', path.dirname(this.ffmpegPath));
    }
    args.push(
      ...buildMediaExtraArgs({
        quality: options.audioOnly ? 'audio' : options.quality,
        subtitles: options.subtitles,
        thumbnail: options.thumbnail,
        audioFormat: options.audioFormat,
        hasFfmpeg,
      }),
    );
    args.push(...this.headerArgs(options.headers));
    args.push(...this.cookieArgsFor(normalizedUrl, options.cookieBrowser, options.cookieFile));
    if (isStreamUrl(normalizedUrl)) {
      args.push('--downloader', 'native');
    }
    args.push(normalizedUrl);

    callbacks.onStatus('resolving');
    // Drop a stale kill intent left over from an earlier run of the same task id.
    this.killIntent.delete(taskId);
    const child = spawn(this.ytdlpPath, args, {
      windowsHide: true,
      env: buildEnv(),
    });
    this.active.set(taskId, child);
    callbacks.onStatus('downloading');

    let stderrTail = '';
    let sawMergeHint = false;
    let settled = false;
    let diskChecked = false;
    let diskError: string | null = null;

    await new Promise<void>((resolve, reject) => {
      child.stdout.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        for (const line of text.split(/\r?\n/)) {
          if (!line) continue;
          const progress = parseProgressTemplateLine(line);
          if (progress) {
            callbacks.onProgress(progress);
            // Disk-space preflight: yt-dlp reports total size on the first progress line.
            if (!diskChecked && progress.totalBytes > 0) {
              diskChecked = true;
              const remaining = Math.max(0, progress.totalBytes - Math.max(0, progress.doneBytes || 0));
              if (remaining > 0) {
                void assertEnoughDiskSpace(options.saveDir, remaining).catch((error: unknown) => {
                  if (diskError) return;
                  diskError = error instanceof Error ? error.message : String(error);
                  this.killIntent.add(taskId);
                  try {
                    child.kill();
                  } catch {
                    /* ignore */
                  }
                });
              }
            }
            continue;
          }
          if (/Merging formats|Fixing MPEG|already been downloaded/i.test(line)) {
            sawMergeHint = true;
            callbacks.onStatus('merging');
          }
          const dest = /\[download\] Destination: (.+)$/i.exec(line);
          if (dest?.[1]) callbacks.onOutputFile?.(dest[1].trim());
          const merged = /\[Merger\] Merging formats into "(.+)"$/i.exec(line);
          if (merged?.[1]) callbacks.onOutputFile?.(merged[1].trim());
        }
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderrTail += chunk.toString('utf8');
        if (stderrTail.length > 200 * 1024) stderrTail = stderrTail.slice(-200 * 1024);
      });
      child.on('error', (error) => {
        if (settled) return;
        settled = true;
        this.active.delete(taskId);
        this.killIntent.delete(taskId);
        callbacks.onStatus('failed', error.message);
        reject(error);
      });
      child.on('close', (code, signal) => {
        if (settled) return;
        settled = true;
        this.active.delete(taskId);
        const intentional = this.killIntent.has(taskId);
        this.killIntent.delete(taskId);
        if (diskError) {
          callbacks.onStatus('failed', diskError);
          reject(new Error(diskError));
          return;
        }
        if (intentional || signal === 'SIGTERM' || signal === 'SIGINT') {
          callbacks.onStatus('paused');
          resolve();
          return;
        }
        if (code === 0) {
          void sawMergeHint;
          callbacks.onStatus('completed');
          resolve();
          return;
        }
        const message = `[MediaEngine] yt-dlp exit=${code} ${stderrTail.slice(-400)}`;
        callbacks.onStatus('failed', message);
        reject(new Error(message));
      });
    });
  }
}
