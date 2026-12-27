/** Shared types between Electron main and React renderer. */

import type { RuleSource } from './rules';

export type TaskStatus =
  | 'queued'
  | 'probing'
  | 'downloading'
  | 'paused'
  | 'merging'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type Category =
  | 'video'
  | 'music'
  | 'program'
  | 'archive'
  | 'document'
  | 'model'
  | 'torrent'
  | 'other';

export type StatusBucket = 'all' | 'active' | 'completed';

export type MediaKind =
  | 'direct'
  | 'video-platform'
  | 'sniffed-media'
  | 'torrent'
  | 'magnet';

/** Queue priority: 0 = high, 1 = normal (default), 2 = low. Lower number starts first. */
export type TaskPriority = 0 | 1 | 2;

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  0: '高',
  1: '普通',
  2: '低',
};

export function normalizeTaskPriority(value: unknown): TaskPriority {
  return value === 0 || value === 2 ? value : 1;
}

/** Action taken after every unfinished task has settled and at least one completed. */
export type AfterAllCompleteAction = 'none' | 'sleep' | 'hibernate' | 'shutdown' | 'quit';

export const AFTER_ALL_COMPLETE_LABELS: Record<AfterAllCompleteAction, string> = {
  none: '不执行',
  sleep: '睡眠',
  hibernate: '休眠',
  shutdown: '关机（60 秒倒计时）',
  quit: '退出 LocalDM',
};

/** What to do when the same URL is added again. */
export type DuplicatePolicy = 'ask' | 'skip' | 'copy' | 'overwrite';

export const DUPLICATE_POLICY_LABELS: Record<DuplicatePolicy, string> = {
  ask: '每次询问',
  skip: '跳过重复链接',
  copy: '新建副本（另存为）',
  overwrite: '覆盖旧任务与文件',
};

export type AppLanguage = 'zh' | 'en';

export const APP_LANGUAGE_LABELS: Record<AppLanguage, string> = {
  zh: '简体中文',
  en: 'English',
};

/** Update channel: stable only, or include prereleases. */
export type UpdateChannel = 'stable' | 'prerelease';

export const UPDATE_CHANNEL_LABELS: Record<UpdateChannel, string> = {
  stable: '稳定版',
  prerelease: '预发布版（含 Beta）',
};

/** Recurring schedule rule for a task. */
export type RecurrenceRule = 'none' | 'daily' | 'weekdays' | 'weekly';

export const RECURRENCE_LABELS: Record<RecurrenceRule, string> = {
  none: '不重复',
  daily: '每天',
  weekdays: '仅工作日',
  weekly: '每周',
};

export const WEEKDAY_LABELS: Record<number, string> = {
  0: '周日',
  1: '周一',
  2: '周二',
  3: '周三',
  4: '周四',
  5: '周五',
  6: '周六',
};

/** Audio conversion target when downloading audio-only media. */
export type MediaAudioFormat = '' | 'mp3' | 'm4a' | 'opus' | 'flac' | 'wav';

export const MEDIA_AUDIO_FORMAT_LABELS: Record<MediaAudioFormat, string> = {
  '': '保持原格式',
  mp3: 'MP3',
  m4a: 'M4A',
  opus: 'Opus',
  flac: 'FLAC',
  wav: 'WAV',
};

export type ChecksumStatus = 'pending' | 'passed' | 'mismatch' | 'error';

export type MediaQuality =
  | 'best'
  | '2160'
  | '1440'
  | '1080'
  | '720'
  | '480'
  | 'audio';

export const MEDIA_QUALITY_LABELS: Record<MediaQuality, string> = {
  best: '最佳画质',
  '2160': '4K (≤2160p)',
  '1440': '2K (≤1440p)',
  '1080': '1080p',
  '720': '720p',
  '480': '480p',
  audio: '仅音频',
};

export type ThemePreference = 'follow' | 'light' | 'dark';

export type AccentPreference =
  | 'blue'
  | 'purple'
  | 'pink'
  | 'orange'
  | 'green'
  | 'teal'
  | 'indigo'
  | 'graphite';

/**
 * Download aggressiveness presets.
 * Sites with WAF/CDN rate limits (e.g. EdgeOne 567) often block high parallelism.
 */
export type DownloadMode = 'default' | 'balanced' | 'turbo' | 'adaptive';

export const DOWNLOAD_MODE_LABELS: Record<DownloadMode, string> = {
  default: '默认',
  balanced: '均衡',
  turbo: '极速',
  adaptive: '自适应',
};

export interface DownloadModePreset {
  id: DownloadMode;
  label: string;
  hint: string;
  maxConnections: number;
  maxConnectionsPerServer: number;
  maxConcurrentTasks: number;
  /** ms between starting parallel segment workers */
  workerStaggerMs: number;
  /** Extra delay between Range requests on the same task (ms) */
  requestGapMs: number;
  /** Probe rate-limit cooldown base (ms) */
  probeCooldownMs: number;
  /** Max probe backoff rounds before giving up */
  probeMaxRounds: number;
  /** Force adaptive rate-limit degrade for this mode */
  adaptiveDegrade?: boolean;
  /** When true, engine uses user-configured connection counts instead of fixed preset numbers */
  useSettingsConnections?: boolean;
}

export const DOWNLOAD_MODE_PRESETS: Record<DownloadMode, DownloadModePreset> = {
  default: {
    id: 'default',
    label: '默认',
    hint: '保守并发，优先稳定；遇站点安全策略拦截时使用',
    maxConnections: 2,
    maxConnectionsPerServer: 2,
    maxConcurrentTasks: 1,
    workerStaggerMs: 400,
    requestGapMs: 120,
    probeCooldownMs: 15000,
    probeMaxRounds: 6,
  },
  balanced: {
    id: 'balanced',
    label: '均衡',
    hint: '适中并发，速度与兼容折中',
    maxConnections: 6,
    maxConnectionsPerServer: 6,
    maxConcurrentTasks: 2,
    workerStaggerMs: 120,
    requestGapMs: 30,
    probeCooldownMs: 8000,
    probeMaxRounds: 4,
  },
  turbo: {
    id: 'turbo',
    label: '极速',
    hint: '高并发抢带宽；CDN/WAF 可能限流或返回 567',
    maxConnections: 16,
    maxConnectionsPerServer: 16,
    maxConcurrentTasks: 4,
    workerStaggerMs: 0,
    requestGapMs: 0,
    probeCooldownMs: 4000,
    probeMaxRounds: 3,
  },
  adaptive: {
    id: 'adaptive',
    label: '自适应',
    hint: '按设置里的连接数启动，限流时自动降并发（推荐日常）',
    maxConnections: 8,
    maxConnectionsPerServer: 8,
    maxConcurrentTasks: 3,
    workerStaggerMs: 80,
    requestGapMs: 20,
    probeCooldownMs: 8000,
    probeMaxRounds: 5,
    adaptiveDegrade: true,
    useSettingsConnections: true,
  },
};

export const ACCENT_LABELS: Record<AccentPreference, string> = {
  blue: '系统蓝',
  purple: '紫',
  pink: '粉',
  orange: '橙',
  green: '绿',
  teal: '青',
  indigo: '靛',
  graphite: '石墨',
};

export interface SegmentProgress {
  start: number;
  end: number;
  done: number;
}

export interface SourceSwitchRecord {
  at: string;
  from: string;
  to: string;
  reason: string;
}

/** Post-download ffmpeg presets (video presets all output .mp4; audio presets output mp3/m4a). */
export type TranscodeTarget = 'mp4' | 'mp4-h265' | 'mp4-720p' | 'mp4-1080p' | 'mp3' | 'm4a';
export type TranscodeHardwareMode = 'auto' | 'off';

export interface PostProcessStep {
  kind: 'extract' | 'transcode';
  status: 'running' | 'done' | 'skipped' | 'error' | 'cancelled';
  detail: string;
  output?: string;
  /** Stable id used to update a running step in place. */
  jobId?: string;
  /** 0–100 while running. */
  percent?: number;
  /** Encoder name actually used (e.g. libx264, h264_nvenc). */
  hardware?: string;
  at: string;
}

export interface DownloadTask {
  id: string;
  url: string;
  pageUrl?: string;
  title?: string;
  filename: string;
  savePath: string;
  category: Category;
  status: TaskStatus;
  totalBytes: number;
  doneBytes: number;
  speedBps: number;
  etaSeconds: number | null;
  canResume: boolean;
  mediaKind: MediaKind;
  segments: SegmentProgress[];
  headers: Record<string, string>;
  /** Per-task download cap in bytes/s; 0 or undefined = unlimited (global limit may still apply). */
  speedLimitBps?: number;
  /** yt-dlp format preference; defaults to AppSettings.defaultMediaQuality when unset. */
  mediaQuality?: MediaQuality;
  /** How many times auto-retry has been scheduled for this task. */
  retryCount?: number;
  /** Live connection budget after adaptive degradation (engine may lower this). */
  effectiveConnections?: number;
  /** Queue priority; missing means normal (1). */
  priority?: TaskPriority;
  /** Manual queue order within a priority bucket (lower runs first). */
  queueOrder?: number;
  /** Source URL that actually delivered the file (defaults to url; updated on mirror failover). */
  activeSourceUrl?: string;
  /** Number of automatic mirror/source switches performed for this task. */
  sourceSwitchCount?: number;
  /** Most recent source switches (newest last, capped). */
  sourceHistory?: SourceSwitchRecord[];
  /** Files or directories produced by post-processing (extracted folder, transcoded file). */
  derivedFiles?: string[];
  /** Post-processing steps executed after completion. */
  postProcessSteps?: PostProcessStep[];
  /** Expected SHA-256 (64 hex chars) supplied by the user; verified after completion. */
  expectedSha256?: string;
  /** Actual SHA-256 computed after the download completes. */
  sha256?: string;
  /** Result of comparing sha256 with expectedSha256 (only set when expectedSha256 exists). */
  checksumStatus?: ChecksumStatus;
  /** Directory tasks write a checksums.txt manifest; this counts the files hashed. */
  checksumFiles?: number;
  /** ISO time before which a queued task must not start. */
  scheduledAt?: string;
  /** Recurring schedule: when set, completion spawns the next occurrence. */
  repeatRule?: RecurrenceRule;
  /** 0 (Sunday) – 6 (Saturday) for repeatRule === 'weekly'. */
  repeatWeekday?: number;
  /** Local time "HH:mm" for recurring runs. */
  repeatTime?: string;
  /** When true, a missed recurring run starts as soon as possible; otherwise it skips to the next slot. */
  repeatCatchUp?: boolean;
  /** yt-dlp options: download/embed subtitles and thumbnail, plus optional audio conversion. */
  mediaSubtitles?: boolean;
  mediaThumbnail?: boolean;
  mediaAudioFormat?: MediaAudioFormat;
  /** Origin of the task (manual/extension/RSS/API/protocol); used by the rule engine. */
  source?: RuleSource;
  /** First matched automation rule id/name at creation time. */
  ruleId?: string;
  ruleName?: string;
  /** Validated fallback mirror URLs (aria2 multi-source route). */
  mirrorUrls?: string[];
  /** When true this task ignores the configured HTTP proxy (used by one-click repair). */
  bypassProxy?: boolean;
  /** BitTorrent file selection (aria2 select-file syntax, e.g. "1,3-5"; empty = all). */
  btSelectFiles?: string;
  /** Per-task seeding policy overrides. */
  btSeedRatio?: number;
  btSeedTimeMin?: number;
  btUploadLimitBps?: number;
  /** Live upload/seeding metrics reported by aria2. */
  btUploadSpeedBps?: number;
  btShareRatio?: number;
  btPiecesDone?: number;
  btPiecesTotal?: number;
  btSeeding?: boolean;
  /** Set when the finished file has the same SHA-256 as an earlier completed task. */
  duplicateOfTaskId?: string;
  duplicateCount?: number;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MediaFormatList {
  title: string;
  webpageUrl?: string;
  duration?: number;
  formats: Array<{
    formatId: string;
    note: string;
    height?: number;
  }>;
  suggestedFormat: string;
}

export interface CapturePayload {
  kind: MediaKind;
  url: string;
  pageUrl?: string;
  title?: string;
  suggestedFilename?: string;
  mediaType?: 'video' | 'audio' | 'file' | 'model' | 'stream';
  category?: Category;
  headers?: Record<string, string>;
  /** Override save directory (absolute path). */
  saveDir?: string;
  /** Create task paused without auto-start. */
  startPaused?: boolean;
  /** Optional SHA-256 expected by the user for post-download verification. */
  expectedSha256?: string;
  /** Queue priority: 0 high, 1 normal, 2 low. */
  priority?: TaskPriority;
  /** ISO time before which the task stays queued. */
  scheduledAt?: string;
  /** Recurring schedule metadata. */
  repeatRule?: RecurrenceRule;
  repeatWeekday?: number;
  repeatTime?: string;
  repeatCatchUp?: boolean;
  /** yt-dlp extra output options. */
  mediaSubtitles?: boolean;
  mediaThumbnail?: boolean;
  mediaAudioFormat?: MediaAudioFormat;
  /** Preferred yt-dlp quality when creating the task. */
  mediaQuality?: MediaQuality;
  /** Origin of the capture; defaults to manual. */
  source?: RuleSource;
  /** Optional fallback mirror URLs validated before enqueue. */
  mirrors?: string[];
  /** Per-task BitTorrent file selection (e.g. "1,3-5"). */
  btSelectFiles?: string;
  /** Per-task seeding/upload overrides. */
  btSeedRatio?: number;
  btSeedTimeMin?: number;
  btUploadLimitBps?: number;
}

export interface AppSettings {
  downloadDir: string;
  maxConnections: number;
  maxConnectionsPerServer: number;
  minSegmentBytes: number;
  maxConcurrentTasks: number;
  globalSpeedLimitBps: number;
  theme: ThemePreference;
  apiPort: number;
  ytdlpPath: string;
  ffmpegPath: string;
  defaultMediaQuality: MediaQuality;
  enableBrowserCapture: boolean;
  takeoverEnabled: boolean;
  notifyOnComplete: boolean;
  openFolderOnComplete: boolean;
  /** HTTP(S) proxy for downloads/yt-dlp/Electron session; empty = direct. */
  httpProxy: string;
  /** Auto-retry budget for failed tasks; 0 disables auto-retry. */
  maxRetryCount: number;
  /** Delay before each auto-retry attempt (ms). */
  retryDelayMs: number;
  /** Cookie header applied to HuggingFace downloads. */
  hfCookie: string;
  /** JSON map of per-site HTTP headers, e.g. {"example.com":{"Referer":"..."}}. */
  siteHeaders: string;
  /** Bearer token for HuggingFace private/limited files. */
  hfToken: string;
  /** Close button / all-windows-closed minimizes to tray instead of quit. */
  minimizeToTray: boolean;
  /** Non-health Local API endpoints require Bearer token when true. */
  requireApiToken: boolean;
  /** aria2c executable path for BT/magnet; empty = auto-detect resources/bin. */
  aria2cPath: string;
  /** Enable BT/magnet downloads via aria2c. */
  enableBt: boolean;
  /** Extra BitTorrent trackers for magnets (newline separated; merged with built-in list). */
  btTrackers: string;
  /** Optional HTTP(S) URL returning a tracker subscription list (plain lines or JSON). */
  btTrackerSubscribeUrl: string;
  /** Fail magnet tasks stuck on metadata for this many seconds (0 = never). */
  btMetadataTimeoutSec: number;
  /** Seed until share ratio reaches this value (0 = use seed time only). */
  btSeedRatio: number;
  /** Seed time after completion in minutes (0 = stop immediately). */
  btSeedTimeMin: number;
  /** Global BT upload cap in bytes/s (0 = unlimited). */
  btUploadLimitBps: number;
  /** Default file selection inside a torrent (aria2 select-file syntax; empty = all). */
  btSelectFiles: string;
  /** Webhook URL for task events (empty disables). */
  webhookUrl: string;
  /** HMAC-SHA256 secret for X-LocalDM-Signature (optional). */
  webhookSecret: string;
  /** Comma-separated webhook events: added,completed,failed,paused,cancelled. */
  webhookEvents: string;
  /** Enable local sandboxed post-download plugins. */
  pluginsEnabled: boolean;
  /** UI accent (pixel-level theme customization). */
  accent: AccentPreference;
  /** Master switch: system/browser downloads default to LocalDM. */
  systemTakeoverEnabled: boolean;
  /** Watch clipboard for download URLs and enqueue them. */
  clipboardTakeoverEnabled: boolean;
  /** Download aggressiveness: default | balanced | turbo */
  downloadMode: DownloadMode;
  /** Auto-degrade connections on WAF/rate-limit (567/403/429…). */
  adaptiveDegrade: boolean;
  /** yt-dlp --cookies-from-browser for cookie-sensitive hosts (twinkstar = 星愿浏览器) */
  cookieBrowser: '' | 'chrome' | 'edge' | 'firefox' | 'twinkstar';
  /** Netscape cookies.txt path for yt-dlp --cookies (e.g. Douyin) */
  cookieFile: string;
  /** Open quality picker when adding platform video tasks */
  askVideoQuality: boolean;
  /** Prefer native HLS engine for .m3u8 when ffmpeg is available */
  useNativeHls: boolean;
  /** Structured proxy (composed into httpProxy for engine/yt-dlp/session). */
  proxyType: 'http' | 'https' | 'socks5' | 'socks4';
  proxyHost: string;
  proxyPort: string;
  proxyUser: string;
  proxyPass: string;
  /** Launch hidden to tray at login. */
  autoLaunch: boolean;
  /** Move completed files into archiveDir. */
  archiveOnComplete: boolean;
  /** Destination directory for completed file archiving; empty disables moving. */
  archiveDir: string;
  /** Automatically extract .zip/.tar/.tar.gz archives after completion (zip-slip safe). */
  postExtractArchive: boolean;
  /** Optional extraction destination; empty extracts to a sibling "<name>.extracted" folder. */
  postExtractDir: string;
  /** Automatically run ffmpeg on completed media files. */
  postTranscodeEnabled: boolean;
  /** Post-process transcode target: video mp4 presets or audio mp3/m4a. */
  postTranscodeTarget: TranscodeTarget;
  /** ffmpeg video encoder selection: auto detects NVENC/QSV/AMF, off forces software. */
  postTranscodeHardware: TranscodeHardwareMode;
  /** Require a valid Ed25519 plugin signature before a plugin is allowed to run. */
  pluginsRequireSignature: boolean;
  /** Trusted plugin signing keys: one SHA-256 fingerprint (hex or base64) per line; empty = accept any valid self-signed key. */
  pluginsTrustedKeys: string;
  /** Enable automation workflows (rules + plugins + webhooks + post-processing pipelines). */
  workflowsEnabled: boolean;
  /** Executable paths (one per line) that workflow run_command steps may invoke. */
  workflowCommandWhitelist: string;
  /** Enable the LAN pairing server for phone remote control. */
  remoteAccessEnabled: boolean;
  /** LAN pairing server port. */
  remoteAccessPort: number;
  /** Allow remote access tokens from non-private IPs (default false = LAN only). */
  remoteAccessAllowPublic: boolean;
  /** Periodically remove completed/cancelled tasks older than cleanupRetentionDays. */
  cleanupEnabled: boolean;
  cleanupRetentionDays: number;
  /** When true expired cleanup also deletes the task's file(s). */
  cleanupDeleteFiles: boolean;
  /** Tracker subscription refresh interval in hours (0 disables the timer). */
  btTrackerRefreshHours: number;
  /** Action to run once every task has settled (after at least one completed). */
  afterAllComplete: AfterAllCompleteAction;
  /** Behavior when a link that already exists in the list is added again. */
  duplicatePolicy: DuplicatePolicy;
  /** Apply scheduleLimitBps during the [scheduleStart, scheduleEnd) local-time window. */
  scheduleEnabled: boolean;
  /** HH:mm local time when the throttled window starts (may cross midnight). */
  scheduleStart: string;
  /** HH:mm local time when the throttled window ends. */
  scheduleEnd: string;
  /** Global speed cap (bytes/s) used inside the schedule window; 0 = disabled. */
  scheduleLimitBps: number;
  /** UI language. */
  language: AppLanguage;
  /** Update channel: stable or prerelease. */
  updateChannel: UpdateChannel;
  /** Periodically check GitHub Releases in the background at startup. */
  updateAutoCheck: boolean;
  /** Automatically download and verify a newer release when one is found. */
  updateAutoDownload: boolean;
  /** Global yt-dlp defaults: subtitles, thumbnail, audio format. */
  mediaSubtitles: boolean;
  mediaThumbnail: boolean;
  mediaAudioFormat: MediaAudioFormat;
  /** Hosts (one per line, e.g. example.com or *.example.com) that bypass the proxy. */
  proxyBypassDomains: string;
  /** Local API read-only mode: reject all mutating requests. */
  apiReadOnly: boolean;
  /** Global shortcut to show/hide the main window (Electron accelerator, empty = disabled). */
  hotkeyShowWindow: string;
  /** Global shortcut to pause/resume all tasks (Electron accelerator, empty = disabled). */
  hotkeyPauseAll: string;
  /** First-run onboarding has been completed or skipped. */
  onboardingDone?: boolean;
  /** 减少透明效果：关闭折射与背景模糊，使用更实的表面。 */
  reduceTransparency?: boolean;
}

export interface EngineHealth {
  apiPort: number;
  tokenRequired: boolean;
  ytdlpAvailable: boolean;
  ffmpegAvailable: boolean;
  aria2cAvailable?: boolean;
  /** Browser/system download takeover master switch. */
  systemTakeoverEnabled?: boolean;
}

export interface StatusCounters {
  all: number;
  active: number;
  completed: number;
  byCategory: Record<Category, number>;
}

export const DEFAULT_SETTINGS: AppSettings = {
  downloadDir: '',
  maxConnections: 8,
  maxConnectionsPerServer: 8,
  minSegmentBytes: 1024 * 1024,
  maxConcurrentTasks: 3,
  globalSpeedLimitBps: 0,
  theme: 'follow',
  apiPort: 37280,
  ytdlpPath: '',
  ffmpegPath: '',
  defaultMediaQuality: 'best',
  enableBrowserCapture: true,
  takeoverEnabled: false,
  notifyOnComplete: true,
  openFolderOnComplete: false,
  httpProxy: '',
  maxRetryCount: 2,
  retryDelayMs: 3000,
  hfCookie: '',
  siteHeaders: '',
  hfToken: '',
  minimizeToTray: true,
  requireApiToken: true,
  aria2cPath: '',
  enableBt: true,
  btTrackers: '',
  btTrackerSubscribeUrl: '',
  btMetadataTimeoutSec: 180,
  btSeedRatio: 0,
  btSeedTimeMin: 0,
  btUploadLimitBps: 0,
  btSelectFiles: '',
  webhookUrl: '',
  webhookSecret: '',
  webhookEvents: 'completed,failed',
  pluginsEnabled: true,
  accent: 'blue',
  systemTakeoverEnabled: false,
  clipboardTakeoverEnabled: false,
  downloadMode: 'adaptive',
  adaptiveDegrade: true,
  cookieBrowser: '',
  cookieFile: '',
  askVideoQuality: false,
  useNativeHls: true,
  proxyType: 'http',
  proxyHost: '',
  proxyPort: '',
  proxyUser: '',
  proxyPass: '',
  autoLaunch: false,
  archiveOnComplete: false,
  archiveDir: '',
  postExtractArchive: false,
  postExtractDir: '',
  postTranscodeEnabled: false,
  postTranscodeTarget: 'mp4',
  postTranscodeHardware: 'auto',
  pluginsRequireSignature: false,
  pluginsTrustedKeys: '',
  workflowsEnabled: true,
  workflowCommandWhitelist: '',
  remoteAccessEnabled: false,
  remoteAccessPort: 37281,
  remoteAccessAllowPublic: false,
  cleanupEnabled: false,
  cleanupRetentionDays: 30,
  cleanupDeleteFiles: false,
  btTrackerRefreshHours: 24,
  afterAllComplete: 'none',
  duplicatePolicy: 'ask',
  scheduleEnabled: false,
  scheduleStart: '09:00',
  scheduleEnd: '18:00',
  scheduleLimitBps: 0,
  language: 'zh',
  updateChannel: 'stable',
  updateAutoCheck: true,
  updateAutoDownload: false,
  mediaSubtitles: false,
  mediaThumbnail: false,
  mediaAudioFormat: '',
  proxyBypassDomains: '',
  apiReadOnly: false,
  hotkeyShowWindow: '',
  hotkeyPauseAll: '',
  onboardingDone: false,
  reduceTransparency: false,
};

export const CATEGORY_LABELS: Record<Category, string> = {
  video: '视频',
  music: '音乐',
  program: '程序',
  archive: '压缩包',
  document: '文档',
  model: '模型',
  torrent: '种子',
  other: '其他',
};

export const STATUS_LABELS: Record<TaskStatus, string> = {
  queued: '排队中',
  probing: '准备中',
  downloading: '下载中',
  paused: '已暂停',
  merging: '合并中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};
