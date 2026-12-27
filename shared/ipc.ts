import type {
  AppSettings,
  DownloadMode,
  DownloadTask,
  EngineHealth,
  MediaAudioFormat,
  MediaFormatList,
  MediaQuality,
  RecurrenceRule,
  TaskPriority,
  UpdateChannel,
} from './types';
import type { ToolInfo, ToolKind, ToolProgress } from './tools';
import type { FeedDownloadMode } from './rss';
import type { PlaylistInfo } from './media';
import type { DownloadRule, RuleHit, RuleResolution, RuleSource } from './rules';
import type { DiagnosticsReport } from './diagnostics';
import type { Workflow, WorkflowRun } from './workflows';
import type {
  RemoteAccessStatus,
  RemotePairingPayload,
  RemoteScope,
} from './remote';

export type TaskRepairAction = 'retry' | 'retry_no_proxy' | 'switch_mirror';

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  hooks: string[];
  enabled: boolean;
  error?: string;
  apiVersion?: number;
  permissions?: string[];
  runCount?: number;
  failureCount?: number;
  lastRunAt?: string;
  lastError?: string;
  logs?: string[];
  /** Plugin signature verification result. */
  signatureStatus?: 'unsigned' | 'valid' | 'invalid' | 'untrusted';
  signerFingerprint?: string;
}

export interface PluginAuditEntry {
  ts: string;
  action: 'reload' | 'enable' | 'disable' | 'run' | 'signature_blocked';
  pluginId: string;
  hook?: string;
  ok: boolean;
  detail?: string;
}

export type WebhookDeliveryStatus = 'pending' | 'retrying' | 'success' | 'failed';

export interface WebhookDeliveryInfo {
  id: string;
  event: string;
  url: string;
  taskId: string;
  filename: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: number;
  createdAt: number;
  updatedAt: number;
  lastStatusCode?: number;
  lastError?: string;
  durationMs?: number;
  task?: DownloadTask;
}

export interface BatchUpdatePatch {
  priority?: TaskPriority;
  category?: DownloadTask['category'];
  saveDir?: string;
}

export interface BatchUpdateResult {
  updated: number;
  skipped: number;
  tasks: DownloadTask[];
}

export interface CleanupResult {
  removed: number;
  deletedFiles: number;
  retentionDays: number;
}

export interface AboutInfo {
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  userDataDir: string;
  appPath: string;
  apiPort: number;
  httpProxy: string;
  disclaimer: string;
  extensionPath?: string;
  downloadMode?: DownloadMode;
}

export interface BootstrapPayload {
  appName: string;
  settings: AppSettings;
  health: EngineHealth;
  tokenPreview: string;
  apiToken: string;
  userDataDir: string;
  about: AboutInfo;
}

export type MenuAction = 'add-url' | 'settings' | 'about';

export interface DuplicateCheckResult {
  active: DownloadTask[];
  completed: DownloadTask[];
}

export interface UpdateAssetInfo {
  name: string;
  size: number;
  url: string;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  notes: string;
  htmlUrl: string;
  publishedAt: string;
  assets: UpdateAssetInfo[];
  checksumAsset?: string;
  /** Release was marked as a prerelease on GitHub. */
  prerelease?: boolean;
  channel?: UpdateChannel;
}

export interface UpdateProgress {
  kind: 'update';
  stage: 'downloading' | 'verifying' | 'done' | 'error';
  fileName: string;
  receivedBytes: number;
  totalBytes: number;
  percent: number;
  message?: string;
}

export interface UpdateDownloadResult {
  path: string;
  sha256: string;
  size: number;
  /** True when the hash matched a checksum published in the release assets. */
  verified: boolean;
  /** True when the asset name looks like a portable build (replace manually after quitting). */
  portable?: boolean;
}

export interface AddTaskOptions {
  headers?: Record<string, string>;
  mediaQuality?: MediaQuality;
  saveDir?: string;
  startPaused?: boolean;
  expectedSha256?: string;
  priority?: TaskPriority;
  scheduledAt?: string;
  /** How to handle existing tasks with the same URL (default: copy). */
  duplicateAction?: 'copy' | 'overwrite' | 'skip';
  /** Optional display title (e.g. playlist item title). */
  title?: string;
  mediaSubtitles?: boolean;
  mediaThumbnail?: boolean;
  mediaAudioFormat?: MediaAudioFormat;
  repeatRule?: RecurrenceRule;
  repeatWeekday?: number;
  repeatTime?: string;
  repeatCatchUp?: boolean;
  /** Optional fallback mirrors for the same file. */
  mirrors?: string[];
  btSelectFiles?: string;
  btSeedRatio?: number;
  btSeedTimeMin?: number;
  btUploadLimitBps?: number;
}

export interface PlaylistProbeResult {
  title: string;
  webpageUrl?: string;
  entries: PlaylistInfo['entries'];
  isPlaylist: boolean;
}

export interface ProxyTestResult {
  ok: boolean;
  latencyMs?: number;
  ip?: string;
  error?: string;
}

export interface TrafficSample {
  t: number;
  bps: number;
}

export interface TrafficSnapshot {
  totalBytes: number;
  todayBytes: number;
  byDay: Array<{ day: string; bytes: number }>;
  activeBps: number;
  globalSamples: TrafficSample[];
  taskSamples: Record<string, TrafficSample[]>;
}

export interface ApiAuditEntry {
  ts: number;
  method: string;
  path: string;
  status: number;
}

export interface TaskImportResult {
  imported: number;
  skipped: number;
  total: number;
  remapped: number;
  renamedIds: number;
  filePath: string;
}

export interface SubscriptionFeed {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  intervalMinutes: number;
  includeKeywords: string;
  excludeKeywords: string;
  useRegex: boolean;
  autoDownload: boolean;
  downloadMode: FeedDownloadMode;
  saveDir?: string;
  priority?: TaskPriority;
  lastCheckedAt?: string;
  lastError?: string;
  lastFound?: number;
  seenCount?: number;
}

export interface FeedCheckResult {
  feedId: string;
  added: number;
  matched: number;
  error?: string;
}

export interface DuplicateFileEntry {
  path: string;
  name: string;
  size: number;
  taskId?: string;
  createdAt?: string;
}

export interface DuplicateGroup {
  sha256: string;
  files: DuplicateFileEntry[];
  totalBytes: number;
  suggestedKeep: string;
}

/** Shared option bag used by the batch-add dialog. */
export type BatchAddOptions = Omit<AddTaskOptions, 'duplicateAction'>;

export interface BatchAddResult {
  added: number;
  skipped: number;
  overwritten: number;
  errors: Array<{ url: string; error: string }>;
}

export interface LocalDmBridge {
  getBootstrap: () => Promise<BootstrapPayload>;
  saveSettings: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  exportSettings: () => Promise<string | null>;
  importSettings: () => Promise<AppSettings | null>;
  resetSettings: () => Promise<AppSettings>;
  exportDiagnostics: () => Promise<string | null>;
  getTheme: () => Promise<AppSettings['theme']>;
  getExtensionStatus: () => Promise<{
    extensionDir: string | null;
    manifestExists: boolean;
  }>;
  copyText: (text: string) => Promise<boolean>;
  listTasks: () => Promise<DownloadTask[]>;
  addTaskUrl: (url: string, options?: AddTaskOptions) => Promise<DownloadTask>;
  addTorrentFile: (
    fileName: string,
    data: Uint8Array,
    options?: { priority?: TaskPriority; startPaused?: boolean; scheduledAt?: string },
  ) => Promise<DownloadTask>;
  checkDuplicate: (url: string) => Promise<DuplicateCheckResult>;
  retryTask: (taskId: string) => Promise<DownloadTask>;
  chooseDirectory: () => Promise<string | null>;
  probeMediaFormats: (url: string) => Promise<MediaFormatList | null>;
  pauseTask: (taskId: string) => Promise<void>;
  resumeTask: (taskId: string) => Promise<void>;
  cancelTask: (taskId: string) => Promise<void>;
  setTaskSpeedLimit: (taskId: string, limitBps: number) => Promise<DownloadTask>;
  setTaskMediaQuality: (taskId: string, quality: MediaQuality) => Promise<DownloadTask>;
  setTaskPriority: (taskId: string, priority: TaskPriority) => Promise<DownloadTask>;
  moveTaskInQueue: (taskId: string, direction: 'up' | 'down') => Promise<DownloadTask>;
  reorderQueueTask: (taskId: string, targetTaskId: string) => Promise<DownloadTask>;
  batchUpdateTasks: (ids: string[], patch: BatchUpdatePatch) => Promise<BatchUpdateResult>;
  removeTask: (taskId: string, deleteFiles: boolean) => Promise<void>;
  /** Detect yt-dlp / ffmpeg / aria2c and read their versions. */
  checkTools: () => Promise<ToolInfo[]>;
  /** Download and install one external tool into userData/bin; resolves with refreshed list. */
  installTool: (kind: ToolKind) => Promise<ToolInfo[]>;
  onToolsProgress: (listener: (progress: ToolProgress) => void) => () => void;
  /** Probe a platform URL for playlist entries without downloading. */
  probePlaylist: (url: string) => Promise<PlaylistProbeResult | null>;
  /** Check GitHub Releases for a newer version (overrides settings channel when given). */
  checkUpdate: (channel?: UpdateChannel) => Promise<UpdateInfo>;
  /** Download a release installer asset and verify its SHA-256 when checksums are published. */
  downloadUpdate: (asset: UpdateAssetInfo) => Promise<UpdateDownloadResult>;
  openUpdateFile: (filePath: string) => Promise<void>;
  /** Run a verified installer silently, quit, and relaunch after install (Windows). */
  installDownloadedUpdate: (filePath: string) => Promise<void>;
  onUpdateProgress: (listener: (progress: UpdateProgress) => void) => () => void;
  onUpdateAvailable: (listener: (info: UpdateInfo) => void) => () => void;
  /** Export task records to a JSON file chosen by the user; returns the saved path or null. */
  exportTasks: (ids?: string[]) => Promise<string | null>;
  /** Import task records from a JSON file and remap the saved root folder to the current download dir. */
  importTasks: () => Promise<TaskImportResult | null>;
  /** Test a proxy URL (or direct connection when empty) and report latency and exit IP. */
  testProxy: (proxyUrl: string) => Promise<ProxyTestResult>;
  getTraffic: () => Promise<TrafficSnapshot>;
  onTrafficUpdated: (listener: (snapshot: TrafficSnapshot) => void) => () => void;
  listSubscriptions: () => Promise<SubscriptionFeed[]>;
  saveSubscription: (feed: Partial<SubscriptionFeed> & { url: string }) => Promise<SubscriptionFeed[]>;
  removeSubscription: (id: string) => Promise<SubscriptionFeed[]>;
  checkSubscriptions: (id?: string) => Promise<FeedCheckResult[]>;
  onSubscriptionsUpdated: (listener: (feeds: SubscriptionFeed[]) => void) => () => void;
  scanDuplicates: () => Promise<DuplicateGroup[]>;
  trashDuplicateFiles: (paths: string[]) => Promise<number>;
  resetApiToken: () => Promise<string>;
  getApiAudit: () => Promise<ApiAuditEntry[]>;
  listRules: () => Promise<DownloadRule[]>;
  saveRule: (rule: DownloadRule) => Promise<{ rule: DownloadRule; rules: DownloadRule[] }>;
  removeRule: (id: string) => Promise<boolean>;
  saveAllRules: (rules: DownloadRule[]) => Promise<DownloadRule[]>;
  reorderRules: (ids: string[]) => Promise<DownloadRule[]>;
  listRuleHits: () => Promise<RuleHit[]>;
  previewRule: (url: string, source?: RuleSource) => Promise<RuleResolution>;
  listPlugins: () => Promise<PluginInfo[]>;
  reloadPlugins: () => Promise<PluginInfo[]>;
  setPluginEnabled: (id: string, enabled: boolean) => Promise<PluginInfo[]>;
  openPluginsDir: () => Promise<void>;
  listPluginAudit: (limit?: number) => Promise<PluginAuditEntry[]>;
  /** Environment self-check for the diagnostics center. */
  runDiagnostics: () => Promise<DiagnosticsReport>;
  /** One-click repair for a failed task. */
  repairTask: (taskId: string, action: TaskRepairAction) => Promise<DownloadTask>;
  cancelPostProcess: (taskId: string) => Promise<boolean>;
  retryPostProcess: (taskId: string) => Promise<DownloadTask>;
  listWorkflows: () => Promise<Workflow[]>;
  saveWorkflow: (workflow: Partial<Workflow> & Record<string, unknown>) => Promise<{ workflow: Workflow; workflows: Workflow[] }>;
  removeWorkflow: (id: string) => Promise<boolean>;
  setWorkflowEnabled: (id: string, enabled: boolean) => Promise<Workflow[]>;
  importWorkflows: () => Promise<{ imported: number; workflows: Workflow[] } | null>;
  exportWorkflows: (ids?: string[]) => Promise<string | null>;
  testWorkflow: (id: string) => Promise<WorkflowRun>;
  listWorkflowRuns: (workflowId?: string) => Promise<WorkflowRun[]>;
  getRemoteStatus: () => Promise<RemoteAccessStatus>;
  setRemoteAccessEnabled: (enabled: boolean) => Promise<RemoteAccessStatus>;
  createRemotePairing: (options?: {
    scope?: RemoteScope;
    ttlMinutes?: number;
    sessionMinutes?: number;
  }) => Promise<RemotePairingPayload>;
  revokeRemoteSession: (id: string) => Promise<RemoteAccessStatus>;
  revokeAllRemoteSessions: () => Promise<RemoteAccessStatus>;
  listWebhookDeliveries: () => Promise<WebhookDeliveryInfo[]>;
  replayWebhookDelivery: (id: string) => Promise<WebhookDeliveryInfo | null>;
  removeWebhookDelivery: (id: string) => Promise<boolean>;
  runCleanup: () => Promise<CleanupResult>;
  updateTrackerSubscription: () => Promise<{ url: string; updatedAt: string; count: number; updated: boolean }>;
  pauseAllTasks: () => Promise<number>;
  resumeAllTasks: () => Promise<number>;
  clearFinishedTasks: () => Promise<number>;
  clearFailedTasks: () => Promise<number>;
  showItemInFolder: (targetPath: string) => Promise<void>;
  openPath: (targetPath: string) => Promise<void>;
  onTasksUpdated: (listener: (tasks: DownloadTask[]) => void) => () => void;
  onMenuAction: (listener: (action: MenuAction) => void) => () => void;
}
