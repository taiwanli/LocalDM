import { EventEmitter } from 'node:events';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type {
  CapturePayload,
  Category,
  DownloadTask,
  MediaAudioFormat,
  MediaQuality,
  PostProcessStep,
  TaskPriority,
  TaskStatus,
} from '../../shared/types';
import { isMediaAudioFormat, isYtDlpUrl, normalizeDownloadUrl } from '../../shared/media';
import { CATEGORY_LABELS, normalizeTaskPriority } from '../../shared/types';
import type { DownloadRule, RuleResolution, RuleSource } from '../../shared/rules';
import { resolveRule } from '../../shared/rules';
import { extractHttpCredentials, headersForUrl, mergeHeaderRecords } from '../../shared/siteHeaders';
import { computeNextOccurrence, isValidRecurrenceRule, parseHHMM, resolveMissedRecurrence } from '../../shared/schedule';
import { proxyForUrl } from '../../shared/proxy';
import { prepareImportedTask } from '../../shared/taskTransfer';
import { HashIndex } from './hashIndex';
import {
  applyContentTypeExtension,
  categoryFromFilename,
  filenameFromUrl,
  isAllowedDownloadUrl,
  isHuggingFaceUrl,
  isMagnetUrl,
  isRemoteProtocolUrl,
  isTorrentUrl,
  sanitizeFilename,
  uniqueFilename,
} from '../../shared/url';
import { RangeEngine, sidecarPathFor } from './rangeEngine';
import {
  MediaEngine,
  defaultFfmpegPath,
  defaultYtdlpPath,
  effectiveMediaLimitBps,
  isStreamUrl,
} from './mediaEngine';
import { TorrentEngine, defaultAria2cPath } from './torrentEngine';
import { ProtocolEngine } from './protocolEngine';
import { normalizeSelectFiles } from './torrentEngine';
import { HlsEngine, isHlsUrl } from './hlsEngine';
import { loadTasksState, normalizeTasksForRestore, saveTasksState } from './taskPersistence';
import {
  moveEntryToDir,
  normalizeSha256,
  sha256Directory,
  sha256File,
} from './postComplete';
import { canTranscode, detectHardwareEncoders, runPostProcessing, type TranscodeTarget } from './postProcess';
import { isTranscodeTarget, type DetectedEncoders } from '../../shared/mediaPresets';
import type { TranscodeHardwareMode } from '../../shared/types';
import type { RuleHit } from '../ruleStore';
import { isRetryableError, retryDelayForAttempt } from '../../shared/retryPolicy';
import { deleteTaskLog, logError, logTask } from '../logger';
import { downloadModePreset, resolveDownloadMode } from '../../shared/downloadMode';
import type { DownloadMode } from '../../shared/types';

export interface TaskRunnerDeps {
  userDataDir: string;
  downloadDir: string;
  maxConnections: number;
  minSegmentBytes: number;
  maxConcurrentTasks: number;
  globalSpeedLimitBps?: number;
  appRoot?: string;
  ytdlpPath?: string;
  ffmpegPath?: string;
  defaultMediaQuality?: MediaQuality;
  /** Global yt-dlp extra options. */
  mediaSubtitles?: boolean;
  mediaThumbnail?: boolean;
  mediaAudioFormat?: MediaAudioFormat;
  httpProxy?: string;
  /** Hosts that bypass httpProxy (see shared/proxy.ts). */
  proxyBypassDomains?: string;
  maxRetryCount?: number;
  retryDelayMs?: number;
  maxConnectionsPerServer?: number;
  hfCookie?: string;
  hfToken?: string;
  /** JSON map of per-site HTTP headers (see shared/siteHeaders.ts). */
  siteHeaders?: string;
  hfConnectionCap?: number;
  aria2cPath?: string;
  enableBt?: boolean;
  btTrackers?: string;
  btMetadataTimeoutSec?: number;
  btSeedRatio?: number;
  btSeedTimeMin?: number;
  btUploadLimitBps?: number;
  btSelectFiles?: string;
  pluginsEnabled?: boolean;
  /** Ordered automation rules applied at task creation. */
  rules?: DownloadRule[];
  adaptiveDegrade?: boolean;
  cookieBrowser?: string;
  cookieFile?: string;
  askVideoQuality?: boolean;
  useNativeHls?: boolean;
  downloadMode?: DownloadMode;
  /** Move finished files into archiveDir (single-file tasks only). */
  archiveOnComplete?: boolean;
  archiveDir?: string;
  /** Post-processing after completion. */
  postExtractArchive?: boolean;
  postExtractDir?: string;
  postTranscodeEnabled?: boolean;
  postTranscodeTarget?: TranscodeTarget;
  postTranscodeHardware?: TranscodeHardwareMode;
  onRuleMatched?: (hit: Omit<RuleHit, 'id' | 'at'>) => void;
  onTaskStatusSettled?: (task: DownloadTask, previousStatus: TaskStatus | undefined) => void;
  /** Fired once a newly captured/created task has been persisted. */
  onTaskCreated?: (task: DownloadTask) => void;
}

export function shouldUseTorrentEngine(task: Pick<DownloadTask, 'mediaKind' | 'url'>): boolean {
  if (task.mediaKind === 'torrent' || task.mediaKind === 'magnet') return true;
  return isMagnetUrl(task.url) || isTorrentUrl(task.url);
}

export function shouldUseProtocolEngine(
  task: Pick<DownloadTask, 'mediaKind' | 'url' | 'mirrorUrls'>,
): boolean {
  if (shouldUseTorrentEngine(task)) return false;
  // HTTP(S) mirrors are handled by RangeEngine (health probe + validated resume/failover);
  // only remote protocols need the aria2-based protocol engine.
  return isRemoteProtocolUrl(task.url);
}

const ACTIVE_STATUSES = new Set<TaskStatus>(['probing', 'downloading', 'merging']);

export function clampRunnerSettings(partial: {
  maxConnections?: number;
  minSegmentBytes?: number;
  maxConcurrentTasks?: number;
}): { maxConnections: number; minSegmentBytes: number; maxConcurrentTasks: number } {
  const maxConnections = Math.min(64, Math.max(1, Math.floor(partial.maxConnections ?? 32)));
  const minSegmentBytes = Math.max(64 * 1024, Math.floor(partial.minSegmentBytes ?? 1024 * 1024));
  const maxConcurrentTasks = Math.min(16, Math.max(1, Math.floor(partial.maxConcurrentTasks ?? 3)));
  return { maxConnections, minSegmentBytes, maxConcurrentTasks };
}

export function shouldUseMediaEngine(task: Pick<DownloadTask, 'mediaKind' | 'url'>): boolean {
  if (shouldUseTorrentEngine(task)) return false;
  if (task.mediaKind === 'video-platform') return true;
  return isStreamUrl(task.url) && !isHlsUrl(task.url);
}

export function shouldUseNativeHls(
  task: Pick<DownloadTask, 'mediaKind' | 'url'>,
  useNativeHls: boolean,
): boolean {
  if (!useNativeHls) return false;
  if (shouldUseTorrentEngine(task)) return false;
  return isHlsUrl(task.url) && task.mediaKind !== 'video-platform';
}

export class TaskRunner extends EventEmitter {
  private readonly engine: RangeEngine;
  private readonly mediaEngine: MediaEngine;
  private readonly torrentEngine: TorrentEngine;
  private readonly protocolEngine: ProtocolEngine;
  private readonly hlsEngine = new HlsEngine();
  private readonly tasks = new Map<string, DownloadTask>();
  private readonly starting = new Set<string>();
  private readonly pendingRetries = new Set<string>();
  private readonly cancelling = new Set<string>();
  private readonly pauseRequests = new Set<string>();
  /** Tasks whose post-completion work (checksum/archive) has already been kicked off. */
  private readonly finalizing = new Set<string>();
  private readonly recentCaptures = new Map<string, number>();
  /** Wake-up timers for queued tasks with a future scheduledAt. */
  private readonly scheduleTimers = new Map<string, NodeJS.Timeout>();
  /** Lower-cased absolute savePath -> owning taskId, prevents concurrent tasks sharing a .part path. */
  private readonly pathReservations = new Map<string, string>();
  private readonly hashIndex: HashIndex;
  private persistTimer: NodeJS.Timeout | null = null;
  private nextQueueOrder = 1;
  /** Serializes post-processing jobs so only one ffmpeg/extract runs at a time. */
  private postProcessChain: Promise<void> = Promise.resolve();
  /** Running post-processing job per task (for cancel). */
  private readonly postProcessJobs = new Map<string, { controller: AbortController; jobId: string }>();
  private encoderCache: { ffmpegPath: string; detected: DetectedEncoders } | null = null;

  constructor(private deps: TaskRunnerDeps) {
    super();
    this.engine = new RangeEngine({
      maxConnections: deps.maxConnections,
      minSegmentBytes: deps.minSegmentBytes,
      sidecarDir: path.join(deps.userDataDir, 'tasks'),
      globalSpeedLimitBps: deps.globalSpeedLimitBps ?? 0,
    });
    const appRoot = deps.appRoot || process.cwd();
    this.mediaEngine = new MediaEngine(
      defaultYtdlpPath(appRoot, deps.ytdlpPath),
      defaultFfmpegPath(appRoot, deps.ffmpegPath),
    );
    this.mediaEngine.setProxy(deps.httpProxy);
    this.mediaEngine.setCookieBrowser(deps.cookieBrowser);
    this.mediaEngine.setCookieFile(deps.cookieFile);
    this.torrentEngine = new TorrentEngine(defaultAria2cPath(appRoot, deps.aria2cPath));
    this.protocolEngine = new ProtocolEngine(defaultAria2cPath(appRoot, deps.aria2cPath));
    this.torrentEngine.configure({
      aria2cPath: defaultAria2cPath(appRoot, deps.aria2cPath),
      userDataDir: deps.userDataDir,
      proxy: deps.httpProxy,
      extraTrackers: String(deps.btTrackers || '')
        .split(/[\r\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      metadataTimeoutMs:
        deps.btMetadataTimeoutSec && deps.btMetadataTimeoutSec > 0
          ? deps.btMetadataTimeoutSec * 1000
          : undefined,
    });
    this.deps = {
      ...this.deps,
      adaptiveDegrade: deps.adaptiveDegrade !== false,
    };
    this.hashIndex = new HashIndex(path.join(deps.userDataDir, 'hash-index.json'));
    this.hydrateFromDisk();
  }

  private hydrateFromDisk(): void {
    const loaded = normalizeTasksForRestore(loadTasksState(this.deps.userDataDir));
    let adjusted = false;
    const chronological = [...loaded].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    let maxOrder = 0;
    for (const task of loaded) {
      if (typeof task.queueOrder === 'number' && Number.isFinite(task.queueOrder)) {
        maxOrder = Math.max(maxOrder, Math.floor(task.queueOrder));
      }
    }
    for (const task of chronological) {
      if (task.queueOrder === undefined || !Number.isFinite(task.queueOrder)) {
        maxOrder += 1;
        task.queueOrder = maxOrder;
        adjusted = true;
      }
    }
    this.nextQueueOrder = maxOrder + 1;
    for (const task of loaded) {
      if (task.status === 'queued' && task.repeatRule && task.repeatRule !== 'none') {
        const resolved = resolveMissedRecurrence(task, new Date());
        if (resolved !== (task.scheduledAt ?? null)) {
          task.scheduledAt = resolved ?? undefined;
          adjusted = true;
        }
      }
      this.tasks.set(task.id, task);
      if (task.status !== 'completed' && task.status !== 'failed' && task.status !== 'cancelled') {
        const key = this.pathKey(task.savePath);
        if (!this.pathReservations.has(key)) this.pathReservations.set(key, task.id);
      }
    }
    if (adjusted) this.persistSoon();
    if (loaded.length) {
      // Delay promote so IPC/window listeners can attach in main process.
      setTimeout(() => this.promoteQueue(), 0);
    }
  }

  /** Persistent SHA-256 index of finished files (dedupe hints / cleanup). */
  getHashIndex(): HashIndex {
    return this.hashIndex;
  }

  /** Record one finished file in the hash index and return earlier same-hash tasks. */
  private recordFinishedHash(task: DownloadTask, sha256: string, size: number): void {
    const matches = this.hashIndex.findByHash(sha256, task.id);
    this.hashIndex.record({
      sha256,
      taskId: task.id,
      filename: task.filename,
      path: task.savePath,
      size,
    });
    this.patch(task.id, {
      duplicateOfTaskId: matches[0]?.taskId,
      duplicateCount: matches.length > 0 ? matches.length : undefined,
    });
  }

  private persistSoon(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      try {
        saveTasksState(this.deps.userDataDir, this.list());
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[TaskRunner] persist tasks failed: ${message}`);
      }
    }, 200);
  }

  private persistNow(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    try {
      saveTasksState(this.deps.userDataDir, this.list());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[TaskRunner] persist tasks failed: ${message}`);
    }
  }

  updateDeps(partial: Partial<TaskRunnerDeps>): void {
    // Merge first, then clamp — clamping a partial object would reset omitted fields to defaults.
    const merged = { ...this.deps, ...partial };
    const clamped = clampRunnerSettings({
      maxConnections: merged.maxConnections,
      minSegmentBytes: merged.minSegmentBytes,
      maxConcurrentTasks: merged.maxConcurrentTasks,
    });
    this.deps = { ...merged, ...clamped };
    if (partial.adaptiveDegrade !== undefined) {
      this.deps.adaptiveDegrade = partial.adaptiveDegrade !== false;
    }
    if (partial.globalSpeedLimitBps !== undefined) {
      this.engine.setGlobalSpeedLimit(Math.max(0, Math.floor(partial.globalSpeedLimitBps)));
    }
    const appRoot = this.deps.appRoot || process.cwd();
    if (
      partial.ytdlpPath !== undefined ||
      partial.ffmpegPath !== undefined ||
      partial.appRoot !== undefined
    ) {
      this.mediaEngine.updatePaths(
        defaultYtdlpPath(appRoot, this.deps.ytdlpPath),
        defaultFfmpegPath(appRoot, this.deps.ffmpegPath),
      );
    }
    if (partial.httpProxy !== undefined) {
      this.mediaEngine.setProxy(this.deps.httpProxy);
    }
    if (partial.cookieBrowser !== undefined) {
      this.mediaEngine.setCookieBrowser(this.deps.cookieBrowser);
    }
    if (partial.cookieFile !== undefined) {
      this.mediaEngine.setCookieFile(this.deps.cookieFile);
    }
    if (partial.downloadMode !== undefined) {
      this.setDownloadMode(resolveDownloadMode(partial.downloadMode));
    }
    if (partial.aria2cPath !== undefined || partial.appRoot !== undefined) {
      this.torrentEngine.updatePath(defaultAria2cPath(appRoot, this.deps.aria2cPath));
      this.torrentEngine.configure({ aria2cPath: this.torrentEngine.path });
      this.protocolEngine.updatePath(this.torrentEngine.path);
    }
    if (
      partial.btTrackers !== undefined ||
      partial.btMetadataTimeoutSec !== undefined ||
      partial.httpProxy !== undefined ||
      partial.userDataDir !== undefined
    ) {
      this.torrentEngine.configure({
        userDataDir: this.deps.userDataDir,
        proxy: this.deps.httpProxy,
        extraTrackers: String(this.deps.btTrackers || '')
          .split(/[\r\n,;]+/)
          .map((s) => s.trim())
          .filter(Boolean),
        metadataTimeoutMs:
          this.deps.btMetadataTimeoutSec && this.deps.btMetadataTimeoutSec > 0
            ? this.deps.btMetadataTimeoutSec * 1000
            : undefined,
      });
    }
  }

  setGlobalSpeedLimit(limitBps: number): void {
    this.engine.setGlobalSpeedLimit(Math.max(0, Math.floor(limitBps)));
    this.deps = { ...this.deps, globalSpeedLimitBps: Math.max(0, Math.floor(limitBps)) };
  }

  shutdownEngines(): void {
    this.protocolEngine.shutdown();
  }

  mediaTools() {
    return {
      ...this.mediaEngine.paths,
      aria2c: this.torrentEngine.path,
    };
  }

  async probeMediaFormats(pageUrl: string) {
    return this.mediaEngine.resolve(normalizeDownloadUrl(pageUrl)) as Promise<
      import('../../shared/types').MediaFormatList
    >;
  }

  /** Probe playlist/collection entries without downloading. */
  async probePlaylist(pageUrl: string) {
    return this.mediaEngine.probePlaylist(pageUrl);
  }

  list(): DownloadTask[] {
    return [...this.tasks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(taskId: string): DownloadTask | undefined {
    return this.tasks.get(taskId);
  }

  private pathKey(candidate: string): string {
    const resolved = path.resolve(candidate);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  private isPathTakenByOther(candidatePath: string, taskId: string): boolean {
    if (fs.existsSync(candidatePath) || fs.existsSync(`${candidatePath}.part`)) return true;
    const owner = this.pathReservations.get(this.pathKey(candidatePath));
    return !!owner && owner !== taskId;
  }

  private releasePathReservations(taskId: string): void {
    for (const [key, owner] of this.pathReservations) {
      if (owner === taskId) this.pathReservations.delete(key);
    }
  }

  private reservePath(taskId: string, savePath: string): void {
    this.releasePathReservations(taskId);
    this.pathReservations.set(this.pathKey(savePath), taskId);
  }

  /** Atomically choose a unique destination and reserve it for this task. */
  private claimSavePath(taskId: string, saveDir: string, proposedName: string): string {
    const name = uniqueFilename(saveDir, proposedName, (candidate) =>
      this.isPathTakenByOther(candidate, taskId),
    );
    this.reservePath(taskId, path.join(saveDir, name));
    return name;
  }

  private upsert(task: DownloadTask): DownloadTask {
    const next: DownloadTask = { ...task, updatedAt: new Date().toISOString() };
    this.tasks.set(next.id, next);
    this.persistSoon();
    this.emit('tasks');
    return next;
  }

  private patch(taskId: string, partial: Partial<DownloadTask>): DownloadTask | undefined {
    const current = this.tasks.get(taskId);
    if (!current) return undefined;
    return this.upsert({ ...current, ...partial });
  }

  /** Update a completed task's canonical path after a plugin moves its file. */
  relocateCompletedFile(taskId: string, nextPath: string): DownloadTask | undefined {
    const current = this.tasks.get(taskId);
    if (!current || current.status !== 'completed' || !nextPath) return current;
    this.reservePath(taskId, nextPath);
    const updated = this.patch(taskId, {
      savePath: nextPath,
      filename: path.basename(nextPath),
    });
    this.persistNow();
    return updated;
  }

  private activeCount(): number {
    let count = this.starting.size;
    for (const task of this.tasks.values()) {
      if (ACTIVE_STATUSES.has(task.status) && !this.starting.has(task.id)) count += 1;
    }
    return count;
  }

  private allocateQueueOrder(): number {
    const value = this.nextQueueOrder;
    this.nextQueueOrder += 1;
    return value;
  }

  private engineOptions(task?: DownloadTask) {
    const mode = resolveDownloadMode(this.deps.downloadMode);
    const preset = downloadModePreset(mode);
    const useSettingsConn = preset.useSettingsConnections === true;
    // Mode preset drives connection/concurrency; task-level effectiveConnections still wins.
    const fallbackConn = useSettingsConn
      ? this.deps.maxConnections || preset.maxConnections
      : preset.maxConnections || this.deps.maxConnections;
    const fallbackPer = useSettingsConn
      ? this.deps.maxConnectionsPerServer || preset.maxConnectionsPerServer
      : preset.maxConnectionsPerServer || this.deps.maxConnectionsPerServer;
    const baseConn =
      task?.effectiveConnections && task.effectiveConnections > 0
        ? task.effectiveConnections
        : fallbackConn;
    const basePer =
      task?.effectiveConnections && task.effectiveConnections > 0
        ? task.effectiveConnections
        : fallbackPer;
    const adaptive =
      preset.adaptiveDegrade === true || this.deps.adaptiveDegrade !== false;
    return {
      maxConnections: baseConn,
      minSegmentBytes: this.deps.minSegmentBytes,
      sidecarDir: path.join(this.deps.userDataDir, 'tasks'),
      globalSpeedLimitBps: this.deps.globalSpeedLimitBps ?? 0,
      taskSpeedLimitBps: task?.speedLimitBps,
      maxConnectionsPerServer: basePer && basePer > 0 ? basePer : baseConn,
      hfConnectionCap: this.deps.hfConnectionCap ?? 4,
      adaptiveDegrade: adaptive,
      workerStaggerMs: preset.workerStaggerMs,
      requestGapMs: preset.requestGapMs,
      probeCooldownMs: preset.probeCooldownMs,
      probeMaxRounds: preset.probeMaxRounds,
      claimSavePath: (taskId: string, saveDir: string, proposedName: string) =>
        this.claimSavePath(taskId, saveDir, proposedName),
    };
  }

  /** Effective concurrent task slots for the current download mode. */
  private maxConcurrentSlots(): number {
    const preset = downloadModePreset(this.deps.downloadMode);
    if (preset.useSettingsConnections) {
      return Math.max(1, this.deps.maxConcurrentTasks || preset.maxConcurrentTasks || 3);
    }
    return Math.max(1, preset.maxConcurrentTasks || this.deps.maxConcurrentTasks || 3);
  }

  get downloadMode(): DownloadMode {
    return resolveDownloadMode(this.deps.downloadMode);
  }

  setDownloadMode(mode: DownloadMode): void {
    this.deps = { ...this.deps, downloadMode: resolveDownloadMode(mode) };
  }

  private isScheduledForFuture(task: DownloadTask, now = Date.now()): boolean {
    if (!task.scheduledAt) return false;
    const at = Date.parse(task.scheduledAt);
    return Number.isFinite(at) && at > now;
  }

  private clearScheduleTimer(taskId: string): void {
    const timer = this.scheduleTimers.get(taskId);
    if (timer) {
      clearTimeout(timer);
      this.scheduleTimers.delete(taskId);
    }
  }

  private armScheduleTimer(task: DownloadTask): void {
    if (this.scheduleTimers.has(task.id) || !task.scheduledAt) return;
    const at = Date.parse(task.scheduledAt);
    if (!Number.isFinite(at) || at <= Date.now()) return;
    // setTimeout caps at ~24.8 days; longer waits re-arm when the timer fires.
    const delay = Math.min(at - Date.now() + 50, 2 ** 31 - 1);
    const timer = setTimeout(() => {
      this.scheduleTimers.delete(task.id);
      const current = this.tasks.get(task.id);
      if (!current) return;
      if (this.isScheduledForFuture(current)) {
        this.armScheduleTimer(current);
        return;
      }
      this.promoteQueue();
    }, delay);
    timer.unref?.();
    this.scheduleTimers.set(task.id, timer);
  }

  private promoteQueue(): void {
    const slots = this.maxConcurrentSlots() - this.activeCount();
    if (slots <= 0) return;
    // Higher priority first (0 = high), then manual queue order, then FIFO creation time.
    const queued = [...this.tasks.values()]
      .filter((task) => task.status === 'queued')
      .sort(
        (a, b) =>
          normalizeTaskPriority(a.priority) - normalizeTaskPriority(b.priority) ||
          (a.queueOrder ?? Number.MAX_SAFE_INTEGER) - (b.queueOrder ?? Number.MAX_SAFE_INTEGER) ||
          a.createdAt.localeCompare(b.createdAt),
      );
    let started = 0;
    for (const task of queued) {
      if (this.isScheduledForFuture(task)) {
        this.armScheduleTimer(task);
        continue;
      }
      if (started >= slots) break;
      started += 1;
      this.clearScheduleTimer(task.id);
      void this.beginEngine(task.id, task.doneBytes > 0 ? 'resume' : 'start').catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        this.handleFailure(task.id, message);
      });
    }
  }

  private scheduleRetry(taskId: string, error?: string): void {
    const task = this.tasks.get(taskId);
    if (!task) return;
    if (task.status === 'cancelled' || this.cancelling.has(taskId)) return;
    if (this.pendingRetries.has(taskId)) return;
    const maxRetry = Math.max(0, Math.floor(this.deps.maxRetryCount ?? 0));
    const attempts = task.retryCount ?? 0;
    // Fail fast on errors that can never succeed on retry (disk full, missing tool, HTTP 404…).
    if (maxRetry <= 0 || attempts >= maxRetry || !isRetryableError(error)) {
      this.patch(taskId, { status: 'failed', error, speedBps: 0, etaSeconds: null });
      this.persistNow();
      this.promoteQueue();
      return;
    }
    const nextAttempt = attempts + 1;
    const delay = retryDelayForAttempt(this.deps.retryDelayMs ?? 3000, nextAttempt);
    this.patch(taskId, {
      status: 'failed',
      error: error
        ? `${error}（自动重试 ${nextAttempt}/${maxRetry}）`
        : `自动重试 ${nextAttempt}/${maxRetry}`,
      speedBps: 0,
      etaSeconds: null,
      retryCount: nextAttempt,
    });
    this.pendingRetries.add(taskId);
    this.persistNow();
    this.promoteQueue();
    setTimeout(() => {
      this.pendingRetries.delete(taskId);
      const current = this.tasks.get(taskId);
      if (!current || current.status !== 'failed') return;
      this.patch(taskId, { status: 'queued', error: undefined });
      this.promoteQueue();
    }, delay);
  }

  private handleFailure(taskId: string, error?: string): void {
    try {
      logError('task failed', taskId, error || '');
      logTask(taskId, 'FAILED', error || '');
    } catch {
      /* ignore */
    }
    this.releasePathReservations(taskId);
    this.scheduleRetry(taskId, error);
  }

  private settleAndPromote(taskId: string, status: DownloadTask['status'], error?: string): void {
    const current = this.tasks.get(taskId);
    if (!current) return;
    const previous = current.status;
    if (this.cancelling.has(taskId)) {
      if (status === 'paused' || status === 'failed' || status === 'completed') {
        this.pendingRetries.delete(taskId);
        this.cancelling.delete(taskId);
        this.pauseRequests.delete(taskId);
        this.patch(taskId, {
          status: 'cancelled',
          error: undefined,
          speedBps: 0,
          etaSeconds: null,
        });
        this.releasePathReservations(taskId);
        this.persistNow();
        this.promoteQueue();
      }
      // Any other status while a cancel is in flight is stale chatter — ignore it.
      return;
    }
    // A cancelled task must never be resurrected by late engine callbacks.
    if (current.status === 'cancelled') return;
    if (status === 'paused') this.pauseRequests.delete(taskId);
    if (status === 'failed') {
      this.handleFailure(taskId, error);
      return;
    }
    this.patch(taskId, {
      status,
      error,
      retryCount: status === 'completed' ? 0 : current.retryCount ?? 0,
      speedBps: status === 'downloading' ? (current.speedBps ?? 0) : 0,
    });
    if (status === 'completed' || status === 'cancelled') {
      this.releasePathReservations(taskId);
      this.persistNow();
    }
    const settled = status === 'completed' || status === 'cancelled' || status === 'paused';
    if (settled) {
      if (status === 'completed') {
        // Checksum + optional archive move run before the settle hook so notifications and
        // "open folder" actions see the final path and verification result.
        void this.finalizeCompletedTask(taskId, previous);
      } else {
        this.emitSettledHook(taskId, previous);
      }
      this.promoteQueue();
    }
  }

  private emitSettledHook(taskId: string, previous: TaskStatus | undefined): void {
    const task = this.tasks.get(taskId);
    if (!task || !this.deps.onTaskStatusSettled) return;
    try {
      this.deps.onTaskStatusSettled(task, previous);
    } catch (hookError) {
      const message = hookError instanceof Error ? hookError.message : String(hookError);
      console.error(`[TaskRunner] onTaskStatusSettled failed id=${taskId}: ${message}`);
    }
  }

  /** Post-completion pipeline: SHA-256, optional archive move, then the settle hook. */
  private async finalizeCompletedTask(taskId: string, previous: TaskStatus | undefined): Promise<void> {
    if (this.finalizing.has(taskId)) return;
    this.finalizing.add(taskId);
    try {
      let task = this.tasks.get(taskId);
      if (!task || task.status !== 'completed') return;
      const originalDir = path.dirname(task.savePath);
      let computedHash: string | null = null;
      let computedSize = 0;
      const expected = normalizeSha256(task.expectedSha256);
      let stat: fs.Stats | null = null;
      try {
        stat = await fsp.stat(task.savePath);
      } catch {
        stat = null;
      }
      if (this.tasks.get(taskId)?.status !== 'completed') return;

      if (stat && stat.isFile()) {
        if (expected) this.patch(taskId, { checksumStatus: 'pending' });
        try {
          const hash = await sha256File(task.savePath);
          const current = this.tasks.get(taskId);
          if (!current || current.status !== 'completed') return;
          let checksumStatus: DownloadTask['checksumStatus'];
          if (expected) {
            checksumStatus = hash === expected ? 'passed' : 'mismatch';
            if (checksumStatus === 'mismatch') {
              try {
                logTask(taskId, 'checksum mismatch', `expected=${expected}`, `actual=${hash}`);
              } catch {
                /* ignore */
              }
            }
          }
          task = this.patch(taskId, { sha256: hash, checksumStatus, checksumFiles: undefined })!;
          computedHash = hash;
          computedSize = stat.size;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          try {
            logError('checksum failed', taskId, message);
          } catch {
            /* ignore */
          }
          task = this.patch(taskId, { checksumStatus: expected ? 'error' : undefined })!;
        }
      } else if (stat && stat.isDirectory()) {
        // Directory tasks (multi-file output): write checksums.txt and compare its hash.
        if (expected) this.patch(taskId, { checksumStatus: 'pending' });
        try {
          const result = await sha256Directory(task.savePath);
          const current = this.tasks.get(taskId);
          if (!current || current.status !== 'completed') return;
          const checksumStatus: DownloadTask['checksumStatus'] = expected
            ? result.manifestSha256 === expected
              ? 'passed'
              : 'mismatch'
            : undefined;
          task = this.patch(taskId, {
            sha256: result.manifestSha256,
            checksumStatus,
            checksumFiles: result.fileCount,
          })!;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          try {
            logError('directory checksum failed', taskId, message);
          } catch {
            /* ignore */
          }
          task = this.patch(taskId, { checksumStatus: expected ? 'error' : undefined })!;
        }
      }

      const archiveDir = String(this.deps.archiveDir || '').trim();
      if (this.deps.archiveOnComplete && archiveDir) {
        try {
          const movedTo = await moveEntryToDir(task.savePath, archiveDir, task.filename);
          if (movedTo !== task.savePath) {
            task = this.patch(taskId, {
              savePath: movedTo,
              filename: path.basename(movedTo),
            })!;
            try {
              logTask(taskId, 'archived', movedTo);
            } catch {
              /* ignore */
            }
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          try {
            logError('archive failed', taskId, message);
          } catch {
            /* ignore */
          }
        }
      }
      const extractOn = Boolean(this.deps.postExtractArchive);
      const transcodeOn = Boolean(this.deps.postTranscodeEnabled);
      if (extractOn || transcodeOn) {
        const latestBefore = this.tasks.get(taskId);
        if (latestBefore && latestBefore.status === 'completed') {
          // Queued + awaited so completion hooks (workflows/webhooks) run after post-processing.
          await this.enqueuePostProcessing(taskId, latestBefore.savePath, extractOn, transcodeOn);
          task = this.tasks.get(taskId) || latestBefore;
        }
      }
      // Duplicate-content index (final path after optional archive move / post-processing).
      let latest = this.tasks.get(taskId) || task;
      if (computedHash && latest) {
        this.recordFinishedHash(latest, computedHash, computedSize);
        latest = this.tasks.get(taskId) || latest;
      }
      // Recurring schedule: enqueue the next occurrence as a fresh task.
      if (latest?.repeatRule && latest.repeatRule !== 'none') {
        const next = computeNextOccurrence(
          latest.repeatRule,
          latest.repeatTime,
          latest.repeatWeekday,
          new Date(),
        );
        if (next) {
          try {
            await this.addFromCapture(
              {
                kind: latest.mediaKind,
                url: latest.url,
                pageUrl: latest.pageUrl,
                title: latest.title,
                category: latest.category,
                headers: latest.headers,
                priority: latest.priority,
                expectedSha256: latest.expectedSha256,
                saveDir: originalDir,
                mediaQuality: latest.mediaQuality,
                scheduledAt: next.toISOString(),
                repeatRule: latest.repeatRule,
                repeatWeekday: latest.repeatWeekday,
                repeatTime: latest.repeatTime,
                repeatCatchUp: latest.repeatCatchUp,
                mediaSubtitles: latest.mediaSubtitles,
                mediaThumbnail: latest.mediaThumbnail,
                mediaAudioFormat: latest.mediaAudioFormat,
              },
              { skipDedupe: true },
            );
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            try {
              logError('recurring spawn failed', taskId, message);
            } catch {
              /* ignore */
            }
          }
        }
      }
      this.persistNow();
      this.emitSettledHook(taskId, previous);
    } finally {
      this.finalizing.delete(taskId);
    }
  }

  private async beginNativeHls(task: DownloadTask): Promise<void> {
    const saveDir = path.dirname(task.savePath);
    await fsp.mkdir(saveDir, { recursive: true });
    if (this.pauseRequests.has(task.id) || this.cancelling.has(task.id)) return;
    const appRoot = this.deps.appRoot || process.cwd();
    const ffmpeg = defaultFfmpegPath(appRoot, this.deps.ffmpegPath);
    const taskRef = task;
    const quality = task.mediaQuality || this.deps.defaultMediaQuality || 'best';
    const maxHeight =
      quality === 'audio' ? undefined : quality === 'best' ? undefined : Number(quality) || undefined;
    try {
      await this.hlsEngine.download(
        task.id,
        {
          saveDir,
          filename: task.filename,
          playlistUrl: normalizeDownloadUrl(task.url),
          headers: task.headers,
          maxHeight,
          maxConnections: this.deps.maxConnectionsPerServer || this.deps.maxConnections,
          ffmpegPath: fs.existsSync(ffmpeg) ? ffmpeg : '',
          proxy: task.bypassProxy ? '' : proxyForUrl(task.url, this.deps.httpProxy || '', this.deps.proxyBypassDomains),
        },
        {
          onProgress: (p) => {
            this.patch(taskRef.id, {
              doneBytes: p.doneBytes,
              totalBytes:
                p.totalBytes && p.totalBytes > 0
                  ? p.totalBytes
                  : this.tasks.get(taskRef.id)?.totalBytes || p.doneBytes || 0,
              speedBps: p.speedBps,
              etaSeconds: p.etaSeconds,
            });
          },
          onStatus: (status, error) => {
            const mapped: DownloadTask['status'] =
              status === 'starting'
                ? 'probing'
                : status === 'downloading'
                  ? 'downloading'
                  : status === 'merging'
                    ? 'merging'
                    : status === 'completed'
                      ? 'completed'
                      : status === 'failed'
                        ? 'failed'
                        : 'paused';
            this.handleEngineStatus(taskRef.id, mapped, error);
          },
          onOutputFile: (filePath) => {
            this.patch(taskRef.id, {
              savePath: filePath,
              filename: path.basename(filePath),
            });
          },
        },
      );
    } catch (error) {
      // onStatus already settles failure/retry; avoid double-scheduling.
      const current = this.tasks.get(taskRef.id);
      if (!current || current.status === 'failed' || current.status === 'paused' || current.status === 'cancelled') return;
      throw error;
    }
  }

  private async beginMedia(task: DownloadTask): Promise<void> {
    const saveDir = path.dirname(task.savePath);
    if (this.pauseRequests.has(task.id) || this.cancelling.has(task.id)) return;
    const taskRef = task;
    const quality = task.mediaQuality || this.deps.defaultMediaQuality || 'best';
    const limitRateBps = effectiveMediaLimitBps(task.speedLimitBps, this.deps.globalSpeedLimitBps);
    try {
      await this.mediaEngine.download(
        task.id,
        task.url,
        {
          saveDir,
          quality,
          limitRateBps,
          headers: task.headers,
          proxy: task.bypassProxy ? '' : proxyForUrl(task.url, this.deps.httpProxy || '', this.deps.proxyBypassDomains),
          cookieBrowser: this.deps.cookieBrowser,
          cookieFile: this.deps.cookieFile,
          outputTemplate: path.join(saveDir, '%(title).200B [%(id)s].%(ext)s'),
          subtitles: task.mediaSubtitles ?? this.deps.mediaSubtitles ?? false,
          thumbnail: task.mediaThumbnail ?? this.deps.mediaThumbnail ?? false,
          audioFormat: task.mediaAudioFormat ?? this.deps.mediaAudioFormat ?? '',
        },
        {
          onProgress: (progress) => {
            const etaSeconds =
              progress.speedBps > 0 && progress.totalBytes > progress.doneBytes
                ? (progress.totalBytes - progress.doneBytes) / progress.speedBps
                : progress.etaSeconds;
            this.patch(taskRef.id, {
              doneBytes: progress.doneBytes,
              totalBytes: progress.totalBytes || this.tasks.get(taskRef.id)?.totalBytes || 0,
              speedBps: progress.speedBps,
              etaSeconds,
            });
          },
          onStatus: (status, error) => {
            const mapped: DownloadTask['status'] =
              status === 'resolving'
                ? 'probing'
                : status === 'downloading'
                  ? 'downloading'
                  : status === 'merging'
                    ? 'merging'
                    : status === 'completed'
                      ? 'completed'
                      : status === 'failed'
                        ? 'failed'
                        : 'paused';
            this.handleEngineStatus(taskRef.id, mapped, error);
          },
          onOutputFile: (filePath) => {
            this.patch(taskRef.id, {
              savePath: filePath,
              filename: path.basename(filePath),
            });
          },
        },
      );
    } catch (error) {
      const current = this.tasks.get(taskRef.id);
      if (!current || current.status === 'failed' || current.status === 'paused' || current.status === 'cancelled') return;
      throw error;
    }
  }

  private async beginTorrent(task: DownloadTask): Promise<void> {
    if (this.deps.enableBt === false) {
      throw new Error('[TaskRunner] BT/磁力未启用：请在设置中打开「启用 BT/磁力下载」');
    }
    const aria2 = defaultAria2cPath(this.deps.appRoot || process.cwd(), this.deps.aria2cPath);
    if (!fs.existsSync(aria2) && !/[\\\\/]aria2c(\\.exe)?$/i.test(aria2)) {
      // bare command may still exist on PATH; only fail clearly when configured path is missing
    }
    if (this.deps.aria2cPath && !fs.existsSync(this.deps.aria2cPath)) {
      throw new Error('[TaskRunner] 未找到 aria2c：请在设置中修正 aria2c 路径，或安装到 resources/bin');
    }
    if (!fs.existsSync(aria2)) {
      const msg = `[TaskRunner] 未找到 aria2c（${aria2}）。FTP/SFTP/WebDAV 与镜像回退需要 aria2c，请在设置 → 进阶安装 aria2c。`;
      if (!this.deps.aria2cPath) {
        // bare command on PATH is allowed; spawn error will surface clearly if absent
      } else {
        throw new Error(msg);
      }
    }
    const saveDir = task.savePath ? path.dirname(task.savePath) : path.join(this.deps.downloadDir, task.category || 'torrent');
    await fsp.mkdir(saveDir, { recursive: true });
    if (this.pauseRequests.has(task.id) || this.cancelling.has(task.id)) return;
    const limitBps = effectiveMediaLimitBps(task.speedLimitBps, this.deps.globalSpeedLimitBps);
    const taskRef = task;
    let source = task.url;
    if (!isMagnetUrl(source) && isTorrentUrl(source) && /^https?:/i.test(source)) {
      const metaName = sanitizeFilename(filenameFromUrl(source) || `${task.id}.torrent`);
      const metaPath = path.join(saveDir, metaName);
      const metaTask: DownloadTask = {
        ...task,
        id: `${task.id}::torrent-meta`,
        savePath: metaPath,
        filename: metaName,
        mediaKind: 'direct',
        category: 'torrent',
        status: 'queued',
      };
      let metaError: string | null = null;
      let actualMetaPath = metaPath;
      // RangeEngine resolves even when download fails — check status + file.
      await this.engine.start(
        metaTask,
        {
          onProgress: () => undefined,
          onStatus: (_id, status, error) => {
            if (status === 'failed') {
              metaError = error || '[TaskRunner] torrent meta download failed';
            }
          },
          onPathResolved: (_id, resolvedPath) => {
            actualMetaPath = resolvedPath;
          },
        },
        this.engineOptions(task),
      );
      if (this.pauseRequests.has(task.id) || this.cancelling.has(task.id)) return;
      if (metaError || !fs.existsSync(actualMetaPath)) {
        throw new Error(metaError || `[TaskRunner] torrent metadata missing path=${actualMetaPath}`);
      }
      source = actualMetaPath;
    }
    try {
      await this.torrentEngine.download(
        task.id,
        {
          saveDir,
          source,
          limitRateBps: limitBps,
          maxConnections: this.deps.maxConnectionsPerServer || this.deps.maxConnections,
          proxy: task.bypassProxy ? '' : this.deps.httpProxy,
          userDataDir: this.deps.userDataDir,
          extraTrackers: String(this.deps.btTrackers || '')
            .split(/[\r\n,;]+/)
            .map((s) => s.trim())
            .filter(Boolean),
          metadataTimeoutMs:
            this.deps.btMetadataTimeoutSec && this.deps.btMetadataTimeoutSec > 0
              ? this.deps.btMetadataTimeoutSec * 1000
              : undefined,
          seedTimeMin: task.btSeedTimeMin ?? this.deps.btSeedTimeMin ?? 0,
          seedRatio: task.btSeedRatio ?? this.deps.btSeedRatio ?? 0,
          uploadLimitBps: task.btUploadLimitBps ?? this.deps.btUploadLimitBps ?? 0,
          selectFiles: task.btSelectFiles ?? this.deps.btSelectFiles ?? '',
        },
        {
          onProgress: (progress) => {
            this.patch(taskRef.id, {
              doneBytes: progress.doneBytes,
              totalBytes: progress.totalBytes || this.tasks.get(taskRef.id)?.totalBytes || 0,
              speedBps: progress.speedBps,
              etaSeconds: progress.etaSeconds,
              btUploadSpeedBps: progress.uploadSpeedBps,
              btShareRatio: progress.shareRatio,
              btPiecesDone: progress.piecesDone,
              btPiecesTotal: progress.piecesTotal,
              btSeeding: progress.seeding,
            });
          },
          onStatus: (status, error) => {
            const mapped: DownloadTask['status'] =
              status === 'starting'
                ? 'probing'
                : status === 'downloading'
                  ? 'downloading'
                  : status === 'completed'
                    ? 'completed'
                    : status === 'failed'
                      ? 'failed'
                      : 'paused';
            if (status === 'completed') {
              void this.resolveTorrentOutput(taskRef.id, saveDir);
              this.handleEngineStatus(taskRef.id, 'completed');
              return;
            }
            this.handleEngineStatus(taskRef.id, mapped, error);
          },
          onLog: (line) => {
            if (!line) return;
            try {
              logTask(taskRef.id, 'aria2', line.slice(0, 400));
            } catch {
              /* ignore */
            }
          },
          onOutputFile: (filePath) => {
            this.patch(taskRef.id, {
              savePath: filePath,
              filename: path.basename(filePath),
            });
          },
        },
      );
    } catch (error) {
      const current = this.tasks.get(taskRef.id);
      if (!current || current.status === 'failed' || current.status === 'paused' || current.status === 'cancelled') return;
      throw error;
    }
  }

  private async beginProtocol(task: DownloadTask): Promise<void> {
    const saveDir = path.dirname(task.savePath);
    await fsp.mkdir(saveDir, { recursive: true });
    if (this.pauseRequests.has(task.id) || this.cancelling.has(task.id)) return;
    const limitBps = effectiveMediaLimitBps(task.speedLimitBps, this.deps.globalSpeedLimitBps);
    const sources = [task.url, ...(task.mirrorUrls || [])].filter(Boolean);
    // aria2 applies --header to every HTTP source. Only forward task headers when all
    // mirrors share the primary host so cookies/auth tokens cannot leak to third-party mirrors.
    let primaryHost = '';
    try {
      primaryHost = new URL(task.url).hostname.toLowerCase();
    } catch {
      primaryHost = '';
    }
    const mirrorsSameHost = (task.mirrorUrls || []).every((mirror) => {
      try {
        const parsed = new URL(mirror);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:'
          ? parsed.hostname.toLowerCase() === primaryHost
          : true;
      } catch {
        return false;
      }
    });
    const protocolHeaders = mirrorsSameHost ? task.headers : {};
    const taskRef = task;
    try {
      await this.protocolEngine.download(
        {
          taskId: task.id,
          saveDir,
          sources,
          filename: task.filename,
          limitRateBps: limitBps,
          proxy: task.bypassProxy ? '' : this.deps.httpProxy,
          headers: protocolHeaders,
        },
        {
          onProgress: (progress) => {
            const etaSeconds =
              progress.speedBps > 0 && progress.totalBytes > progress.doneBytes
                ? (progress.totalBytes - progress.doneBytes) / progress.speedBps
                : progress.etaSeconds;
            this.patch(taskRef.id, {
              doneBytes: progress.doneBytes,
              totalBytes: progress.totalBytes || this.tasks.get(taskRef.id)?.totalBytes || 0,
              speedBps: progress.speedBps,
              etaSeconds,
            });
          },
          onStatus: (status, error) => {
            const mapped: DownloadTask['status'] =
              status === 'starting'
                ? 'probing'
                : status === 'downloading'
                  ? 'downloading'
                  : status === 'completed'
                    ? 'completed'
                    : status === 'failed'
                      ? 'failed'
                      : 'paused';
            this.handleEngineStatus(taskRef.id, mapped, error);
          },
          onLog: (line) => {
            if (!line) return;
            try {
              logTask(taskRef.id, 'protocol', line.slice(0, 400));
            } catch {
              /* ignore */
            }
          },
          onOutputFile: (filePath) => {
            this.reservePath(taskRef.id, filePath);
            this.patch(taskRef.id, { savePath: filePath, filename: path.basename(filePath) });
          },
        },
      );
    } catch (error) {
      const current = this.tasks.get(taskRef.id);
      if (!current || current.status === 'failed' || current.status === 'paused' || current.status === 'cancelled') return;
      throw error;
    }
  }

  private async resolveTorrentOutput(taskId: string, dir: string): Promise<void> {
    try {
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      const files: { path: string; mtime: number; size: number; name: string }[] = [];
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (/\.(aria2|torrent)$/i.test(entry.name)) continue;
        const full = path.join(dir, entry.name);
        const st = await fsp.stat(full);
        files.push({ path: full, mtime: st.mtimeMs, size: st.size, name: entry.name });
      }
      files.sort((a, b) => b.mtime - a.mtime || b.size - a.size);
      const top = files[0];
      if (top) {
        this.patch(taskId, { savePath: top.path, filename: top.name });
      } else {
        this.patch(taskId, { savePath: dir });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[TaskRunner] resolveTorrentOutput failed id=${taskId}: ${message}`);
    }
  }

  private async beginEngine(taskId: string, mode: 'start' | 'resume'): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`[TaskRunner] unknown task id=${taskId}`);
    if (
      this.engine.isRunning(taskId) ||
      this.mediaEngine.isRunning(taskId) ||
      this.torrentEngine.isRunning(taskId) ||
      this.protocolEngine.isRunning(taskId) ||
      this.hlsEngine.isRunning(taskId) ||
      this.starting.has(taskId)
    ) {
      return;
    }
    if (this.activeCount() >= this.maxConcurrentSlots()) {
      this.patch(taskId, { status: 'queued' });
      return;
    }
    this.starting.add(taskId);
    try {
      // A cancel/pause may have landed while this task was waiting for a slot.
      const latest = this.tasks.get(taskId);
      if (
        !latest ||
        latest.status === 'cancelled' ||
        latest.status === 'paused' ||
        latest.status === 'completed' ||
        latest.status === 'failed'
      ) {
        return;
      }
      this.patch(taskId, { status: 'queued', error: undefined });
      if (shouldUseTorrentEngine(task)) {
        await this.beginTorrent(task);
      } else if (shouldUseProtocolEngine(task)) {
        await this.beginProtocol(task);
      } else if (shouldUseNativeHls(task, this.deps.useNativeHls !== false)) {
        await this.beginNativeHls(task);
      } else if (shouldUseMediaEngine(task)) {
        await this.beginMedia(task);
      } else if (mode === 'resume') {
        await this.engine.resume(task, this.callbacks(), this.engineOptions(task));
      } else {
        await this.engine.start(task, this.callbacks(), this.engineOptions(task));
      }
    } finally {
      this.starting.delete(taskId);
      // If the task is still 'queued', it never started (e.g. beginTorrent threw before
      // any status callback). Promoting here would immediately re-enter beginEngine on the
      // same task before the catch handler marks it failed — repeated failure churn.
      const after = this.tasks.get(taskId);
      if (after && after.status !== 'queued') this.promoteQueue();
    }
  }

  /** Abort the engine currently working on a task (best effort; no-op when idle). */
  private haltEngines(taskId: string, cancel: boolean): void {
    if (this.torrentEngine.isRunning(taskId)) {
      if (cancel) this.torrentEngine.cancel(taskId);
      else this.torrentEngine.pause(taskId);
    }
    if (this.protocolEngine.isRunning(taskId)) {
      if (cancel) this.protocolEngine.cancel(taskId);
      else this.protocolEngine.pause(taskId);
    }
    if (this.mediaEngine.isRunning(taskId)) {
      if (cancel) this.mediaEngine.cancel(taskId);
      else this.mediaEngine.pause(taskId);
    }
    if (this.hlsEngine.isRunning(taskId)) {
      if (cancel) this.hlsEngine.cancel(taskId);
      else this.hlsEngine.pause(taskId);
    }
    // RangeEngine has no distinct cancel: abort is the same and status is resolved by TaskRunner.
    void this.engine.pause(taskId);
  }

  /**
   * Route engine status updates through TaskRunner. If a pause/cancel was requested
   * just before the engine became active, enforce it here instead of losing the request.
   */
  private handleEngineStatus(taskId: string, status: DownloadTask['status'], error?: string): void {
    const active = status === 'probing' || status === 'downloading' || status === 'merging';
    if (active) {
      if (this.cancelling.has(taskId) || this.tasks.get(taskId)?.status === 'cancelled') {
        this.haltEngines(taskId, true);
      } else if (this.pauseRequests.has(taskId)) {
        this.haltEngines(taskId, false);
      }
    }
    this.settleAndPromote(taskId, status, error);
  }

  private applyAuthHeaders(url: string, headers: Record<string, string>): Record<string, string> {
    const siteDefaults = headersForUrl(this.deps.siteHeaders || '', url);
    const next = mergeHeaderRecords(siteDefaults, headers);
    if (!isHuggingFaceUrl(url)) return next;
    const cookie = (this.deps.hfCookie || '').trim();
    const token = (this.deps.hfToken || '').trim();
    if (cookie && !next.Cookie && !next.cookie) next.Cookie = cookie;
    if (token && !next.Authorization && !next.authorization) next.Authorization = `Bearer ${token}`;
    return next;
  }

  /** Same URL within 8s is treated as duplicate (extension double-fire / protocol+HTTP). */
  private takeRecentCapture(url: string): boolean {
    const now = Date.now();
    for (const [key, at] of this.recentCaptures) {
      if (now - at > 8000) this.recentCaptures.delete(key);
    }
    if (this.recentCaptures.has(url)) return false;
    this.recentCaptures.set(url, now);
    return true;
  }

  async addFromCapture(
    payload: CapturePayload,
    options?: { skipDedupe?: boolean },
  ): Promise<DownloadTask> {
    if (!options?.skipDedupe && !this.takeRecentCapture(payload.url)) {
      const existing = [...this.tasks.values()].find(
        (task) => task.url === payload.url && task.status !== 'cancelled',
      );
      if (existing) return existing;
    }
    let rawUrl = normalizeDownloadUrl(payload.url);
    let credentialAuth: string | undefined;
    const credentialUrl = extractHttpCredentials(rawUrl);
    if (credentialUrl.authorization) {
      rawUrl = credentialUrl.url;
      credentialAuth = credentialUrl.authorization;
    }
    const magnet = isMagnetUrl(rawUrl);
    const localTorrent =
      !magnet && payload.kind === 'torrent' && path.isAbsolute(rawUrl) && fs.existsSync(rawUrl);
    const torrentish = magnet || localTorrent || isTorrentUrl(rawUrl);
    if (!magnet && !localTorrent && !isAllowedDownloadUrl(rawUrl)) {
      throw new Error(
        `[TaskRunner] url rejected (http/https/ftp/ftps/sftp/webdav/webdavs/magnet only) url=${rawUrl.slice(0, 80)}`,
      );
    }
    const baseFilename = sanitizeFilename(
      payload.suggestedFilename ||
        (localTorrent
          ? path.basename(rawUrl)
          : magnet
            ? `magnet-${Date.now().toString(36)}`
            : filenameFromUrl(rawUrl)) ||
        'download.bin',
    );
    const platform = !torrentish && (payload.kind === 'video-platform' || isYtDlpUrl(rawUrl));
    const mediaKind: CapturePayload['kind'] = torrentish
      ? magnet
        ? 'magnet'
        : 'torrent'
      : platform
        ? 'video-platform'
        : payload.kind;
    const source: RuleSource = payload.source || 'manual';
    // Rule engine: first matching enabled rule; explicit per-task fields win.
    const resolvedRule: RuleResolution = torrentish
      ? {}
      : resolveRule(
          this.deps.rules || [],
          { url: rawUrl, filename: baseFilename, source },
          { downloadDir: this.deps.downloadDir },
        );
    const filename = sanitizeFilename(resolvedRule.filename || baseFilename);
    const category =
      payload.category ||
      resolvedRule.category ||
      (torrentish ? 'torrent' : platform ? 'video' : categoryFromFilename(filename));
    const saveDir = payload.saveDir?.trim()
      ? payload.saveDir.trim()
      : resolvedRule.saveDir?.trim()
        ? resolvedRule.saveDir.trim()
        : path.join(this.deps.downloadDir, category);
    await fsp.mkdir(saveDir, { recursive: true });
    const useMedia =
      !torrentish &&
      !isRemoteProtocolUrl(rawUrl) &&
      (platform || isStreamUrl(rawUrl) || isHlsUrl(rawUrl));
    const explicitHeaders: Record<string, string> = { ...(payload.headers ?? {}) };
    if (credentialAuth && !Object.keys(explicitHeaders).some((key) => key.toLowerCase() === 'authorization')) {
      explicitHeaders.Authorization = credentialAuth;
    }
    const headers = torrentish ? {} : this.applyAuthHeaders(rawUrl, explicitHeaders);
    const mediaTitle = useMedia && payload.title ? sanitizeFilename(payload.title) : '';
    const taskId = randomUUID();
    let finalName = applyContentTypeExtension(
      useMedia ? `${mediaTitle || filename}` : filename,
      null,
    );
    finalName = this.claimSavePath(taskId, saveDir, finalName);
    const mirrors: string[] = [];
    const seenMirrors = new Set<string>([rawUrl]);
    for (const candidate of [...(payload.mirrors || []), ...(resolvedRule.mirrors || [])]) {
      const cleaned = normalizeDownloadUrl(String(candidate || '').trim());
      if (!cleaned || seenMirrors.has(cleaned) || !isAllowedDownloadUrl(cleaned)) continue;
      if (magnet || localTorrent) continue;
      seenMirrors.add(cleaned);
      mirrors.push(cleaned);
      if (mirrors.length >= 8) break;
    }
    const btSelectFiles = normalizeSelectFiles(payload.btSelectFiles);
    const startPaused = Boolean(payload.startPaused || resolvedRule.startPaused);
    const repeatRule =
      isValidRecurrenceRule(payload.repeatRule) && payload.repeatRule !== 'none'
        ? payload.repeatRule
        : undefined;
    const repeatTime = repeatRule && parseHHMM(payload.repeatTime) !== null ? String(payload.repeatTime).trim() : undefined;
    let scheduledAt =
      payload.scheduledAt && Number.isFinite(Date.parse(payload.scheduledAt))
        ? new Date(payload.scheduledAt).toISOString()
        : undefined;
    if (repeatRule && !scheduledAt) {
      const next = computeNextOccurrence(
        repeatRule,
        repeatTime,
        payload.repeatWeekday,
        new Date(),
      );
      if (next) scheduledAt = next.toISOString();
    }
    const task: DownloadTask = {
      id: taskId,
      url: rawUrl,
      pageUrl: payload.pageUrl,
      title: payload.title,
      filename: finalName,
      savePath: path.join(saveDir, finalName),
      category,
      status: 'queued',
      totalBytes: 0,
      doneBytes: 0,
      speedBps: 0,
      etaSeconds: null,
      canResume: useMedia || torrentish || isRemoteProtocolUrl(rawUrl) || mirrors.length > 0,
      mediaKind,
      source,
      ruleId: resolvedRule.ruleId,
      ruleName: resolvedRule.ruleName,
      mirrorUrls: mirrors.length ? mirrors : undefined,
      btSelectFiles: btSelectFiles || undefined,
      btSeedRatio: Number.isFinite(Number(payload.btSeedRatio)) && Number(payload.btSeedRatio) > 0
        ? Number(payload.btSeedRatio)
        : undefined,
      btSeedTimeMin: Number.isFinite(Number(payload.btSeedTimeMin)) && Number(payload.btSeedTimeMin) > 0
        ? Number(payload.btSeedTimeMin)
        : undefined,
      btUploadLimitBps: Number.isFinite(Number(payload.btUploadLimitBps)) && Number(payload.btUploadLimitBps) > 0
        ? Math.floor(Number(payload.btUploadLimitBps))
        : undefined,
      speedLimitBps: resolvedRule.speedLimitBps,
      mediaQuality:
        platform || isHlsUrl(rawUrl)
          ? this.deps.defaultMediaQuality || 'best'
          : undefined,
      mediaSubtitles: payload.mediaSubtitles,
      mediaThumbnail: payload.mediaThumbnail,
      mediaAudioFormat: isMediaAudioFormat(payload.mediaAudioFormat)
        ? payload.mediaAudioFormat
        : undefined,
      repeatRule,
      repeatWeekday:
        repeatRule === 'weekly' && typeof payload.repeatWeekday === 'number'
          ? Math.min(6, Math.max(0, Math.floor(payload.repeatWeekday)))
          : undefined,
      repeatTime,
      repeatCatchUp: repeatRule ? Boolean(payload.repeatCatchUp) : undefined,
      segments: [],
      headers,
      retryCount: 0,
      priority: payload.priority !== undefined ? normalizeTaskPriority(payload.priority) : resolvedRule.priority ?? 1,
      queueOrder: this.allocateQueueOrder(),
      activeSourceUrl: rawUrl,
      expectedSha256: normalizeSha256(payload.expectedSha256),
      scheduledAt,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (task.scheduledAt && Date.parse(task.scheduledAt) <= Date.now()) task.scheduledAt = undefined;
    this.upsert(task);
    logTask(task.id, 'created', rawUrl, 'save', task.savePath);
    if (task.ruleId) {
      logTask(task.id, 'rule', `${task.ruleId} ${task.ruleName || ''}`.trim());
      try {
        this.deps.onRuleMatched?.({
          ruleId: task.ruleId,
          ruleName: task.ruleName || '',
          url: task.url,
          filename: task.filename,
          source,
          taskId: task.id,
        });
      } catch {
        /* rule hit history is best effort */
      }
    }
    if (startPaused) {
      const pausedTask = this.patch(task.id, { status: 'paused' })!;
      logTask(task.id, 'startPaused');
      this.notifyTaskCreated(pausedTask);
      return pausedTask;
    }
    this.promoteQueue();
    const createdTask = this.tasks.get(task.id)!;
    this.notifyTaskCreated(createdTask);
    return createdTask;
  }

  private notifyTaskCreated(task: DownloadTask): void {
    if (!this.deps.onTaskCreated) return;
    try {
      this.deps.onTaskCreated(task);
    } catch (error) {
      console.error(`[TaskRunner] onTaskCreated failed id=${task.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async addUrl(
    url: string,
    options?: {
      headers?: Record<string, string>;
      saveDir?: string;
      startPaused?: boolean;
    },
  ): Promise<DownloadTask> {
    return this.addFromCapture(
      {
        kind: 'direct',
        url,
        headers: options?.headers,
        saveDir: options?.saveDir,
        startPaused: options?.startPaused,
      },
      { skipDedupe: true },
    );
  }

  async createTask(input: {
    url: string;
    headers?: Record<string, string>;
    title?: string;
    suggestedFilename?: string;
    category?: string;
    priority?: TaskPriority;
    expectedSha256?: string;
    saveDir?: string;
    mediaQuality?: MediaQuality;
    startPaused?: boolean;
    scheduledAt?: string;
    repeatRule?: CapturePayload['repeatRule'];
    repeatWeekday?: number;
    repeatTime?: string;
    repeatCatchUp?: boolean;
    mediaSubtitles?: boolean;
    mediaThumbnail?: boolean;
    mediaAudioFormat?: MediaAudioFormat;
    mirrors?: string[];
    btSelectFiles?: string;
    btSeedRatio?: number;
    btSeedTimeMin?: number;
    btUploadLimitBps?: number;
  }): Promise<DownloadTask> {
    const task = await this.addFromCapture(
      {
        kind: 'direct',
        url: input.url,
        headers: input.headers,
        title: input.title,
        suggestedFilename: input.suggestedFilename,
        category: input.category as CapturePayload['category'],
        priority: input.priority,
        expectedSha256: input.expectedSha256,
        saveDir: input.saveDir,
        startPaused: input.startPaused,
        scheduledAt: input.scheduledAt,
        repeatRule: input.repeatRule,
        repeatWeekday: input.repeatWeekday,
        repeatTime: input.repeatTime,
        repeatCatchUp: input.repeatCatchUp,
        mediaSubtitles: input.mediaSubtitles,
        mediaThumbnail: input.mediaThumbnail,
        mediaAudioFormat: input.mediaAudioFormat,
        source: 'api',
        mirrors: input.mirrors,
        btSelectFiles: input.btSelectFiles,
        btSeedRatio: input.btSeedRatio,
        btSeedTimeMin: input.btSeedTimeMin,
        btUploadLimitBps: input.btUploadLimitBps,
      },
      { skipDedupe: true },
    );
    if (input.mediaQuality) {
      return this.patch(task.id, { mediaQuality: input.mediaQuality })!;
    }
    return task;
  }

  /** Tasks selected for export (all when ids is empty). */
  exportTasks(ids?: string[]): DownloadTask[] {
    if (!ids || ids.length === 0) return this.list();
    const wanted = new Set(ids);
    return this.list().filter((task) => wanted.has(task.id));
  }

  /**
   * Import task records parsed from an export file.
   * Id collisions get a fresh id, the root folder is remapped and nothing starts automatically.
   */
  importTasks(input: { tasks: DownloadTask[]; fromRoot: string; toRoot: string }): {
    imported: number;
    skipped: number;
    total: number;
    remapped: number;
    renamedIds: number;
  } {
    const existingIds = new Set(this.tasks.keys());
    let imported = 0;
    let skipped = 0;
    let remapped = 0;
    let renamedIds = 0;
    for (const raw of input.tasks) {
      try {
        const prepared = prepareImportedTask(raw, {
          existingIds,
          fromRoot: input.fromRoot,
          toRoot: input.toRoot,
          newId: () => randomUUID(),
        });
        existingIds.add(prepared.task.id);
        this.tasks.set(prepared.task.id, prepared.task);
        if (
          prepared.task.status !== 'completed' &&
          prepared.task.status !== 'failed' &&
          prepared.task.status !== 'cancelled'
        ) {
          this.reservePath(prepared.task.id, prepared.task.savePath);
        }
        imported += 1;
        if (prepared.remapped) remapped += 1;
        if (prepared.renamedId) renamedIds += 1;
      } catch {
        skipped += 1;
      }
    }
    if (imported > 0) {
      this.persistNow();
      this.emit('tasks');
      this.promoteQueue();
    }
    return { imported, skipped, total: input.tasks.length, remapped, renamedIds };
  }

  /** Tasks that share the same normalized URL (active or completed). */
  findDuplicates(url: string): { active: DownloadTask[]; completed: DownloadTask[] } {
    const target = normalizeDownloadUrl(String(url || '').trim());
    const active: DownloadTask[] = [];
    const completed: DownloadTask[] = [];
    for (const task of this.tasks.values()) {
      if (task.status === 'cancelled') continue;
      const same = task.url === target || normalizeDownloadUrl(task.url) === target;
      if (!same) continue;
      if (task.status === 'completed') completed.push(task);
      else active.push(task);
    }
    return { active, completed };
  }

  private async enqueuePostProcessing(
    taskId: string,
    filePath: string,
    extractOn: boolean,
    transcodeOn: boolean,
  ): Promise<void> {
    const job = this.postProcessChain.then(() =>
      this.applyPostProcessing(taskId, filePath, extractOn, transcodeOn),
    );
    this.postProcessChain = job.catch(() => undefined);
    return job;
  }

  private async applyPostProcessing(
    taskId: string,
    filePath: string,
    extractOn: boolean,
    transcodeOn: boolean,
  ): Promise<void> {
    const latest = this.tasks.get(taskId);
    if (!latest || latest.status !== 'completed') return;
    const rawTarget = this.deps.postTranscodeTarget;
    const target: TranscodeTarget = isTranscodeTarget(rawTarget) ? rawTarget : 'mp4';
    const ffmpegPath = defaultFfmpegPath(this.deps.appRoot || process.cwd(), this.deps.ffmpegPath);
    const jobId = `pp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const controller = new AbortController();
    const willTranscode = transcodeOn && canTranscode(filePath, target);
    if (willTranscode) {
      const runningStep: PostProcessStep = {
        kind: 'transcode',
        status: 'running',
        detail: '准备转码…',
        jobId,
        percent: 0,
        at: new Date().toISOString(),
      };
      this.patch(taskId, {
        postProcessSteps: [...(latest.postProcessSteps || []), runningStep],
      });
      this.postProcessJobs.set(taskId, { controller, jobId });
    }
    let availableEncoders: DetectedEncoders | null = null;
    if (willTranscode) {
      const hardware = this.deps.postTranscodeHardware ?? 'auto';
      if (hardware !== 'off' && fs.existsSync(ffmpegPath)) {
        if (this.encoderCache?.ffmpegPath === ffmpegPath) {
          availableEncoders = this.encoderCache.detected;
        } else {
          availableEncoders = await detectHardwareEncoders(ffmpegPath);
          this.encoderCache = { ffmpegPath, detected: availableEncoders };
        }
      }
    }
    try {
      const result = await runPostProcessing(filePath, {
        extractArchive: extractOn,
        extractDir: String(this.deps.postExtractDir || '').trim(),
        transcodeEnabled: transcodeOn,
        transcodeTarget: target,
        ffmpegPath,
        transcodeHardware: this.deps.postTranscodeHardware ?? 'auto',
        availableEncoders,
        signal: controller.signal,
        onProgress: (percent, detail) => {
          const current = this.tasks.get(taskId);
          if (!current) return;
          let changed = false;
          const steps = (current.postProcessSteps || []).map((step) => {
            if (step.jobId !== jobId) return step;
            changed = true;
            return { ...step, percent, detail };
          });
          if (changed) this.patch(taskId, { postProcessSteps: steps });
        },
      });
      const current = this.tasks.get(taskId) || latest;
      const baseSteps = (current.postProcessSteps || []).filter((step) => step.jobId !== jobId);
      const mergedDerived = [...(current.derivedFiles || [])];
      for (const file of result.derivedFiles) {
        if (!mergedDerived.includes(file)) mergedDerived.push(file);
      }
      if (result.steps.length || willTranscode) {
        this.patch(taskId, {
          postProcessSteps: [...baseSteps, ...result.steps],
          ...(mergedDerived.length ? { derivedFiles: mergedDerived } : {}),
        });
      }
      for (const step of result.steps) {
        try {
          logTask(taskId, 'post-process', step.kind, step.status, step.detail.slice(0, 160));
        } catch {
          /* ignore */
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      try {
        logError('post-process failed', taskId, message);
      } catch {
        /* ignore */
      }
      const current = this.tasks.get(taskId) || latest;
      const baseSteps = (current.postProcessSteps || []).filter((step) => step.jobId !== jobId);
      const failedStep: PostProcessStep = {
        kind: transcodeOn && !extractOn ? 'transcode' : 'extract',
        status: 'error',
        detail: message,
        at: new Date().toISOString(),
      };
      this.patch(taskId, { postProcessSteps: [...baseSteps, failedStep] });
    } finally {
      const active = this.postProcessJobs.get(taskId);
      if (active?.jobId === jobId) this.postProcessJobs.delete(taskId);
    }
  }

  /** Abort the currently running transcode/extract job for a task (if any). */
  cancelPostProcess(taskId: string): boolean {
    const job = this.postProcessJobs.get(taskId);
    if (!job) return false;
    try {
      job.controller.abort();
    } catch {
      /* ignore */
    }
    return true;
  }

  /** Re-run configured post-processing on an already completed task. */
  async retryPostProcess(taskId: string): Promise<DownloadTask> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`[TaskRunner] unknown task id=${taskId}`);
    if (task.status !== 'completed') throw new Error('只有已完成的任务可以重试后处理');
    const extractOn = Boolean(this.deps.postExtractArchive);
    const transcodeOn = Boolean(this.deps.postTranscodeEnabled);
    if (!extractOn && !transcodeOn) {
      throw new Error('未启用任何后处理步骤，请先在设置中开启自动解压或自动转码');
    }
    if (this.postProcessJobs.has(taskId)) throw new Error('该任务正在后处理中');
    const filePath = task.savePath;
    const job = this.postProcessChain.then(() =>
      this.applyPostProcessing(taskId, filePath, extractOn, transcodeOn),
    );
    this.postProcessChain = job.catch(() => undefined);
    await job;
    return this.tasks.get(taskId) || task;
  }

  /** One-click repair action for a failed task: retry, retry without proxy, or rotate mirror. */
  async repairTask(
    taskId: string,
    action: 'retry' | 'retry_no_proxy' | 'switch_mirror',
  ): Promise<DownloadTask> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`[TaskRunner] unknown task id=${taskId}`);
    if (ACTIVE_STATUSES.has(task.status)) throw new Error('任务正在运行，无需修复重试');
    if (action === 'retry_no_proxy') {
      this.patch(taskId, { bypassProxy: true });
      return this.retryNow(taskId);
    }
    if (action === 'switch_mirror') {
      const currentUrl = task.url;
      const mirrors = (task.mirrorUrls || []).filter(
        (item): item is string => typeof item === 'string' && item.length > 0 && item !== currentUrl,
      );
      if (!mirrors.length) throw new Error('该任务没有配置可切换的镜像地址');
      const [nextUrl, ...rest] = mirrors;
      const rotated = [...rest, currentUrl].slice(0, 8);
      this.patch(taskId, {
        url: nextUrl,
        mirrorUrls: rotated,
        activeSourceUrl: undefined,
        sourceSwitchCount: (task.sourceSwitchCount || 0) + 1,
        sourceHistory: [
          ...(task.sourceHistory || []),
          {
            at: new Date().toISOString(),
            from: currentUrl,
            to: nextUrl,
            reason: '手动切换镜像重试',
          },
        ].slice(-20),
      });
      return this.retryNow(taskId);
    }
    if (task.bypassProxy) this.patch(taskId, { bypassProxy: false });
    return this.retryNow(taskId);
  }

  /** Manual “retry now”: reset the retry budget and put a failed/cancelled/paused task back in queue. */
  async retryNow(taskId: string): Promise<DownloadTask> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`[TaskRunner] unknown task id=${taskId}`);
    if (ACTIVE_STATUSES.has(task.status)) return task;
    this.pendingRetries.delete(taskId);
    this.cancelling.delete(taskId);
    this.pauseRequests.delete(taskId);
    this.finalizing.delete(taskId);
    this.clearScheduleTimer(taskId);
    const updated = this.patch(taskId, {
      status: 'queued',
      error: undefined,
      retryCount: 0,
      speedBps: 0,
      etaSeconds: null,
      scheduledAt: undefined,
    })!;
    this.promoteQueue();
    return this.tasks.get(updated.id) || updated;
  }

  async clearFailed(): Promise<number> {
    const failed = [...this.tasks.values()].filter((task) => task.status === 'failed');
    for (const task of failed) {
      this.clearScheduleTimer(task.id);
      this.releasePathReservations(task.id);
      this.tasks.delete(task.id);
      await deleteTaskLog(task.id);
    }
    if (failed.length) this.persistNow();
    if (failed.length) this.emit('tasks');
    this.promoteQueue();
    return failed.length;
  }

  private callbacks() {
    return {
      onProgress: (
        taskId: string,
        doneBytes: number,
        segments: DownloadTask['segments'],
        speedBps: number,
      ) => {
        const current = this.tasks.get(taskId);
        if (!current) return;
        const segTotal = segments.length ? Math.max(...segments.map((segment) => segment.end)) : 0;
        const totalBytes = segTotal || current.totalBytes;
        const etaSeconds =
          speedBps > 0 && totalBytes > doneBytes ? (totalBytes - doneBytes) / speedBps : null;
        this.patch(taskId, {
          doneBytes,
          segments,
          speedBps,
          totalBytes: totalBytes || current.totalBytes,
          etaSeconds,
        });
      },
      onStatus: (taskId: string, status: DownloadTask['status'], error?: string) => {
        try {
          logTask(taskId, 'status', status, error || '');
        } catch {
          /* ignore */
        }
        this.handleEngineStatus(taskId, status, error);
      },
      onPathResolved: (taskId: string, savePath: string, filename: string) => {
        this.reservePath(taskId, savePath);
        this.patch(taskId, { savePath, filename });
        logTask(taskId, 'path resolved', savePath);
      },
      onAdaptive: (
        taskId: string,
        info: { effectiveConnections: number; message: string },
      ) => {
        this.patch(taskId, { effectiveConnections: info.effectiveConnections });
        if (info.message && info.message !== `effectiveConnections=${info.effectiveConnections}`) {
          logError('adaptive', taskId, info.message);
        }
      },
      onSourceSwitch: (taskId: string, info: { from: string; to: string; reason: string }) => {
        const task = this.tasks.get(taskId);
        if (!task) return;
        const history = [
          ...(task.sourceHistory || []),
          { at: new Date().toISOString(), from: info.from, to: info.to, reason: info.reason.slice(0, 200) },
        ].slice(-20);
        this.patch(taskId, {
          activeSourceUrl: info.to,
          sourceSwitchCount: (task.sourceSwitchCount || 0) + 1,
          sourceHistory: history,
          totalBytes: 0,
          doneBytes: 0,
          segments: [],
        });
        logTask(taskId, 'source switch', `${info.from} -> ${info.to}`, info.reason.slice(0, 120));
      },
    };
  }

  async start(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`[TaskRunner] unknown task id=${taskId}`);
    if (
      this.engine.isRunning(taskId) ||
      this.mediaEngine.isRunning(taskId) ||
      this.torrentEngine.isRunning(taskId) ||
      this.protocolEngine.isRunning(taskId) ||
      this.hlsEngine.isRunning(taskId)
    ) {
      return;
    }
    this.pendingRetries.delete(taskId);
    this.cancelling.delete(taskId);
    this.pauseRequests.delete(taskId);
    this.finalizing.delete(taskId);
    this.clearScheduleTimer(taskId);
    this.patch(taskId, { status: 'queued', error: undefined, retryCount: 0, scheduledAt: undefined });
    this.promoteQueue();
  }

  async pause(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`[TaskRunner] unknown task id=${taskId}`);
    if (
      task.status === 'paused' ||
      task.status === 'cancelled' ||
      task.status === 'completed' ||
      task.status === 'failed'
    ) {
      return;
    }
    const anyRunning =
      this.engine.isRunning(taskId) ||
      this.mediaEngine.isRunning(taskId) ||
      this.torrentEngine.isRunning(taskId) ||
      this.protocolEngine.isRunning(taskId) ||
      this.hlsEngine.isRunning(taskId);
    if (!anyRunning && !this.starting.has(taskId)) {
      // Queued (or waiting for its schedule) but not yet started: flip to paused.
      this.clearScheduleTimer(taskId);
      this.patch(taskId, { status: 'paused', speedBps: 0, etaSeconds: null });
      this.persistSoon();
      return;
    }
    this.pauseRequests.add(taskId);
    if (!anyRunning) {
      // Handed to beginEngine but the engine is not active yet — mark paused now;
      // handleEngineStatus will abort it as soon as it reports any activity.
      this.patch(taskId, { status: 'paused', speedBps: 0, etaSeconds: null });
      this.persistSoon();
    }
    this.haltEngines(taskId, false);
  }

  async resume(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`[TaskRunner] unknown task id=${taskId}`);
    // BT/RPC: keep gid mapping on pause — unpause instead of re-adding magnet
    if (this.torrentEngine.isRunning(taskId) || this.torrentEngine.isPaused(taskId)) {
      const ok = await this.torrentEngine.resumeRpc(taskId);
      if (ok) {
        this.pauseRequests.delete(taskId);
        this.finalizing.delete(taskId);
        this.patch(taskId, { status: 'downloading', error: undefined, retryCount: 0 });
        this.persistNow();
        this.emit('tasks');
        return;
      }
    }
    if (
      this.engine.isRunning(taskId) ||
      this.mediaEngine.isRunning(taskId) ||
      this.torrentEngine.isRunning(taskId) ||
      this.protocolEngine.isRunning(taskId) ||
      this.hlsEngine.isRunning(taskId)
    ) {
      return;
    }
    this.pendingRetries.delete(taskId);
    this.pauseRequests.delete(taskId);
    this.cancelling.delete(taskId);
    this.finalizing.delete(taskId);
    this.clearScheduleTimer(taskId);
    this.patch(taskId, { status: 'queued', error: undefined, retryCount: 0, scheduledAt: undefined });
    this.promoteQueue();
  }

  async cancel(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task) return;
    this.cancelling.add(taskId);
    this.pendingRetries.delete(taskId);
    this.pauseRequests.delete(taskId);
    this.clearScheduleTimer(taskId);
    this.haltEngines(taskId, true);
    this.patch(taskId, { status: 'cancelled', speedBps: 0, etaSeconds: null, error: undefined });
    this.releasePathReservations(taskId);
    this.persistNow();
    // Keep cancelling until engines report settle; clear if nothing was running.
    if (
      !this.torrentEngine.isRunning(taskId) &&
      !this.mediaEngine.isRunning(taskId) &&
      !this.engine.isRunning(taskId) &&
      !this.protocolEngine.isRunning(taskId) &&
      !this.hlsEngine.isRunning(taskId)
    ) {
      this.cancelling.delete(taskId);
    }
    this.promoteQueue();
  }

  setTaskSpeedLimit(taskId: string, limitBps: number): DownloadTask {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`[TaskRunner] unknown task id=${taskId}`);
    const nextLimit = Math.max(0, Math.floor(limitBps));
    this.engine.setTaskSpeedLimit(taskId, nextLimit);
    return this.patch(taskId, { speedLimitBps: nextLimit })!;
  }

  setTaskMediaQuality(taskId: string, quality: MediaQuality): DownloadTask {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`[TaskRunner] unknown task id=${taskId}`);
    return this.patch(taskId, { mediaQuality: quality })!;
  }

  /** Change queue priority (0 high, 1 normal, 2 low). Takes effect on the next queue pass. */
  setTaskPriority(taskId: string, priority: TaskPriority): DownloadTask {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`[TaskRunner] unknown task id=${taskId}`);
    const next = normalizeTaskPriority(priority);
    const updated = this.patch(taskId, { priority: next })!;
    if (updated.status === 'queued') this.promoteQueue();
    return updated;
  }

  /** Queued tasks in the exact order promoteQueue would start them. */
  private queuedInOrder(): DownloadTask[] {
    return [...this.tasks.values()]
      .filter((task) => task.status === 'queued')
      .sort(
        (a, b) =>
          normalizeTaskPriority(a.priority) - normalizeTaskPriority(b.priority) ||
          (a.queueOrder ?? Number.MAX_SAFE_INTEGER) - (b.queueOrder ?? Number.MAX_SAFE_INTEGER) ||
          a.createdAt.localeCompare(b.createdAt),
      );
  }

  /** Move a queued task up/down by one position; adjacent priority/order slots are swapped. */
  moveTaskInQueue(taskId: string, direction: 'up' | 'down'): DownloadTask {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`[TaskRunner] unknown task id=${taskId}`);
    if (task.status !== 'queued') throw new Error('仅排队中的任务可以调整队列顺序');
    const queued = this.queuedInOrder();
    const index = queued.findIndex((item) => item.id === taskId);
    const targetIndex = index + (direction === 'up' ? -1 : 1);
    if (index < 0 || targetIndex < 0 || targetIndex >= queued.length) return task;
    const other = queued[targetIndex];
    const taskPriority = normalizeTaskPriority(task.priority);
    const otherPriority = normalizeTaskPriority(other.priority);
    const taskOrder = task.queueOrder ?? index + 1;
    const otherOrder = other.queueOrder ?? targetIndex + 1;
    this.patch(task.id, { priority: otherPriority, queueOrder: otherOrder });
    this.patch(other.id, { priority: taskPriority, queueOrder: taskOrder });
    this.persistSoon();
    this.promoteQueue();
    return this.tasks.get(taskId) || task;
  }

  /** Drag-and-drop reorder: insert taskId before targetTaskId in the effective queue order. */
  reorderQueueTask(taskId: string, targetTaskId: string): DownloadTask {
    const task = this.tasks.get(taskId);
    const target = this.tasks.get(targetTaskId);
    if (!task) throw new Error(`[TaskRunner] unknown task id=${taskId}`);
    if (!target) throw new Error(`[TaskRunner] unknown task id=${targetTaskId}`);
    if (task.status !== 'queued' || target.status !== 'queued') {
      throw new Error('仅排队中的任务可以调整队列顺序');
    }
    if (taskId === targetTaskId) return task;
    const order = this.queuedInOrder();
    const fromIndex = order.findIndex((item) => item.id === taskId);
    if (fromIndex < 0) return task;
    const priorityPool = order.map((item) => normalizeTaskPriority(item.priority)).sort((a, b) => a - b);
    const next = [...order];
    const [moved] = next.splice(fromIndex, 1);
    const targetIndex = next.findIndex((item) => item.id === targetTaskId);
    const insertAt = targetIndex < 0 ? next.length : targetIndex;
    next.splice(insertAt, 0, moved);
    next.forEach((item, index) => {
      this.patch(item.id, { priority: priorityPool[index], queueOrder: index + 1 });
    });
    this.persistSoon();
    this.promoteQueue();
    return this.tasks.get(taskId) || task;
  }

  /** Batch edit priority/category/saveDir (saveDir only for queued tasks without partial files). */
  batchUpdate(
    ids: string[],
    patch: { priority?: TaskPriority; category?: Category; saveDir?: string },
  ): { updated: number; skipped: number; tasks: DownloadTask[] } {
    const uniqueIds = [...new Set((ids || []).filter((id): id is string => typeof id === 'string' && !!id))];
    if (!uniqueIds.length) throw new Error('未选择任务');
    const hasPriority = patch.priority !== undefined;
    const hasCategory = patch.category !== undefined;
    const hasSaveDir = patch.saveDir !== undefined && String(patch.saveDir).trim() !== '';
    if (!hasPriority && !hasCategory && !hasSaveDir) {
      throw new Error('批量编辑至少需要优先级、分类或保存目录中的一项');
    }
    if (hasCategory && !(CATEGORY_LABELS as Record<string, string>)[String(patch.category)]) {
      throw new Error(`无效分类：${String(patch.category)}`);
    }
    if (hasPriority && ![0, 1, 2].includes(Number(patch.priority))) {
      throw new Error('优先级必须是 0、1 或 2');
    }
    const saveDirRaw = hasSaveDir ? path.resolve(String(patch.saveDir).trim()) : '';
    const updatedIds: string[] = [];
    const skippedIds: string[] = [];
    for (const id of uniqueIds) {
      const task = this.tasks.get(id);
      if (!task) {
        skippedIds.push(id);
        continue;
      }
      const next: Partial<DownloadTask> = {};
      if (hasPriority) next.priority = normalizeTaskPriority(patch.priority);
      if (hasCategory) next.category = patch.category;
      let dir = '';
      if (hasSaveDir) {
        // Changing saveDir on queued tasks only: paused/running tasks may already own .part bytes.
        if (task.status !== 'queued') {
          if (!hasPriority && !hasCategory) {
            skippedIds.push(id);
            continue;
          }
        } else {
          dir = saveDirRaw;
        }
      }
      if (dir) {
        fs.mkdirSync(dir, { recursive: true });
        const claimedName = this.claimSavePath(task.id, dir, task.filename);
        next.savePath = path.join(dir, claimedName);
        next.filename = claimedName;
      }
      if (Object.keys(next).length) {
        this.patch(id, next);
        updatedIds.push(id);
      } else {
        skippedIds.push(id);
      }
    }
    if (!updatedIds.length) {
      return { updated: 0, skipped: skippedIds.length, tasks: [] };
    }
    this.persistSoon();
    this.promoteQueue();
    return {
      updated: updatedIds.length,
      skipped: skippedIds.length,
      tasks: updatedIds.map((id) => this.tasks.get(id)).filter((task): task is DownloadTask => Boolean(task)),
    };
  }

  /** Remove finished/cancelled tasks older than retentionDays; optionally deletes their files. */
  async cleanupExpiredTasks(options: {
    retentionDays: number;
    deleteFiles: boolean;
    now?: number;
  }): Promise<{ removed: number; deletedFiles: number; retentionDays: number }> {
    const days = Math.max(1, Math.floor(Number(options.retentionDays) || 0));
    const now = options.now ?? Date.now();
    const cutoff = now - days * 24 * 3600 * 1000;
    const expired = [...this.tasks.values()].filter((task) => {
      if (task.status !== 'completed' && task.status !== 'cancelled') return false;
      const at = Date.parse(task.updatedAt || task.createdAt || '');
      return Number.isFinite(at) && at <= cutoff;
    });
    let deletedFiles = 0;
    for (const task of expired) {
      const hadFile = fs.existsSync(task.savePath);
      await this.remove(task.id, options.deleteFiles);
      if (options.deleteFiles && hadFile) deletedFiles += 1;
    }
    return { removed: expired.length, deletedFiles, retentionDays: days };
  }

  async pauseAll(): Promise<number> {
    const targets = [...this.tasks.values()].filter(
      (task) =>
        ACTIVE_STATUSES.has(task.status) ||
        task.status === 'queued' ||
        this.starting.has(task.id),
    );
    for (const task of targets) {
      await this.pause(task.id).catch(() => undefined);
    }
    return targets.length;
  }

  async resumeAll(): Promise<number> {
    let count = 0;
    for (const task of this.tasks.values()) {
      if (task.status === 'paused' || task.status === 'queued' || task.status === 'failed') {
        this.pendingRetries.delete(task.id);
        this.cancelling.delete(task.id);
        this.pauseRequests.delete(task.id);
        this.patch(task.id, { status: 'queued', error: undefined, retryCount: 0 });
        count += 1;
      }
    }
    this.promoteQueue();
    return count;
  }

  async clearFinished(): Promise<number> {
    const finished = [...this.tasks.values()].filter(
      (task) => task.status === 'completed' || task.status === 'cancelled',
    );
    const sidecarDir = path.join(this.deps.userDataDir, 'tasks');
    for (const task of finished) {
      this.tasks.delete(task.id);
      this.releasePathReservations(task.id);
      this.pauseRequests.delete(task.id);
      this.finalizing.delete(task.id);
      this.clearScheduleTimer(task.id);
      // Cancelled tasks keep their range sidecar; never leave orphan metadata behind.
      await fsp.rm(sidecarPathFor(sidecarDir, task.id), { force: true }).catch(() => undefined);
      await fsp
        .rm(sidecarPathFor(sidecarDir, `${task.id}::torrent-meta`), { force: true })
        .catch(() => undefined);
      await deleteTaskLog(task.id);
    }
    if (finished.length) this.persistNow();
    if (finished.length) this.emit('tasks');
    this.promoteQueue();
    return finished.length;
  }

  async remove(taskId: string, deleteFiles: boolean): Promise<void> {
    const task = this.tasks.get(taskId);
    this.pauseRequests.delete(taskId);
    this.cancelling.add(taskId);
    this.pendingRetries.delete(taskId);
    this.haltEngines(taskId, true);
    // Wait briefly for engines to release file handles; Windows refuses to delete open files.
    const deadline = Date.now() + 3000;
    while (
      (this.engine.isRunning(taskId) ||
        this.mediaEngine.isRunning(taskId) ||
        this.torrentEngine.isRunning(taskId) ||
        this.protocolEngine.isRunning(taskId) ||
        this.hlsEngine.isRunning(taskId)) &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    this.cancelling.delete(taskId);
    this.finalizing.delete(taskId);
    this.clearScheduleTimer(taskId);
    this.tasks.delete(taskId);
    this.releasePathReservations(taskId);
    if (deleteFiles) this.hashIndex.removeTask(taskId);
    this.persistNow();
    this.emit('tasks');
    if (deleteFiles && task) {
      const target = task.savePath;
      const isDir = await fsp
        .stat(target)
        .then((s) => s.isDirectory())
        .catch(() => false);
      if (isDir) {
        await fsp.rm(target, { recursive: true, force: true }).catch(() => undefined);
      } else {
        await fsp.rm(target, { force: true }).catch(() => undefined);
        await fsp.rm(`${target}.part`, { force: true }).catch(() => undefined);
      }
      for (const derived of task.derivedFiles || []) {
        if (!derived || path.resolve(derived) === path.resolve(target)) continue;
        const derivedDir = await fsp
          .stat(derived)
          .then((s) => s.isDirectory())
          .catch(() => false);
        if (derivedDir) await fsp.rm(derived, { recursive: true, force: true }).catch(() => undefined);
        else await fsp.rm(derived, { force: true }).catch(() => undefined);
      }
    }
    const sidecarDir = path.join(this.deps.userDataDir, 'tasks');
    await fsp.rm(sidecarPathFor(sidecarDir, taskId), { force: true }).catch(() => undefined);
    await fsp
      .rm(sidecarPathFor(sidecarDir, `${taskId}::torrent-meta`), { force: true })
      .catch(() => undefined);
    await deleteTaskLog(taskId);
    this.promoteQueue();
  }
}
