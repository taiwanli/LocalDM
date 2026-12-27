import {
  app,
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  net,
  safeStorage,
  session,
  shell,
} from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { APP_NAME, API_DEFAULT_PORT, PROTOCOL_SCHEME } from '../shared/constants';
import {
  DEFAULT_SETTINGS,
  normalizeTaskPriority,
  type AppSettings,
  type DownloadTask,
  type MediaQuality,
  type TaskPriority,
  type TaskStatus,
} from '../shared/types';
import { isToolKind, TOOL_KINDS, type ToolKind } from '../shared/tools';
import {
  installTool,
  listTools,
  resolveToolPath,
  settingsKeyForTool,
  type FetchLike,
} from './tools/toolManager';
import { buildAfterAllCommand, isValidAfterAllAction } from './systemActions';
import { isAllTasksSettledForPower } from './engine/postComplete';
import { TaskRunner, clampRunnerSettings } from './engine/taskRunner';
import { RuleHitStore, RuleStore, ruleHitsFilePath, rulesFilePath } from './ruleStore';
import { WebhookOutbox } from './webhookOutbox';
import {
  TRACKER_CACHE_FILE,
  fetchTrackerSubscription,
  mergeTrackerText,
  type TrackerCache,
} from './btTrackers';
import { parseSiteHeaders } from '../shared/siteHeaders';
import { PluginManager, applyPluginFileActions, type PluginHook } from './plugins';
import { WorkflowStore } from './workflowStore';
import { WorkflowEngine } from './workflowEngine';
import { RemoteAccessServer } from './remoteAccess';
import { runEnvironmentDiagnostics } from './diagnostics';
import { closeTaskDatabase } from './engine/taskPersistence';
import { isTranscodeTarget } from '../shared/mediaPresets';
import { diagnoseTaskFailure, type DiagnosticsReport } from '../shared/diagnostics';
import type {
  RemoteAccessStatus,
  RemotePairingPayload,
  RemoteScope,
} from '../shared/remote';
import type { Workflow, WorkflowRun } from '../shared/workflows';
import {
  deliverWebhook,
  eventEnabled,
  isValidWebhookUrl,
  type WebhookEvent,
} from './webhook';
import type { PluginInfo } from '../shared/ipc';
import { resolveRule, type DownloadRule, type RuleSource } from '../shared/rules';
import { filenameFromUrl } from '../shared/url';
import { LocalApiServer } from './api/server';
import {
  classifyClipboardDownloadText,
  decodeProtocolCapture,
} from '../shared/protocolUrl';
import { parseCaptureBody } from './api/protocol';
import type {
  AddTaskOptions,
  ApiAuditEntry,
  BatchUpdatePatch,
  CleanupResult,
  PlaylistProbeResult,
  ProxyTestResult,
  TaskImportResult,
  TrafficSnapshot,
  UpdateDownloadResult,
  UpdateInfo,
  WebhookDeliveryInfo,
} from '../shared/ipc';
import type { CapturePayload, DuplicatePolicy, UpdateChannel } from '../shared/types';
import { deleteTaskLog, getLogDir, initLogger, log, logError } from './logger';
import {
  buildProxyBypassRules,
  effectiveHttpProxy,
  parseProxyUrl,
  proxyForUrl,
} from '../shared/proxy';
import { effectiveScheduledLimit, msUntilScheduleChange } from '../shared/schedule';
import { translate } from '../shared/i18n';
import { isMediaAudioFormat } from '../shared/media';
import { parseTaskTransfer, serializeTasks } from '../shared/taskTransfer';
import { TrafficTracker } from './traffic';
import { SubscriptionManager, fetchFeedText } from './subscriptions';
import {
  downloadUpdateAsset,
  extractChecksumForAsset,
  fetchLatestRelease,
  fetchTextAsset,
  isAllowedUpdateUrl,
  isPortableAssetName,
  pickInstallerAsset,
  sha256FileHex,
  type FetchLike as UpdateFetchLike,
  type UpdateAsset,
  type UpdateProgress,
} from './updater';

// Isolated profile for automated Electron end-to-end tests.
if (process.env.LOCALDM_E2E_USER_DATA) {
  try {
    fs.mkdirSync(process.env.LOCALDM_E2E_USER_DATA, { recursive: true });
    app.setPath('userData', process.env.LOCALDM_E2E_USER_DATA);
  } catch {
    /* ignore */
  }
}

const isDev = !app.isPackaged;
let mainWindow: BrowserWindow | null = null;
let taskRunner: TaskRunner | null = null;
let apiServer: LocalApiServer | null = null;
let tray: Tray | null = null;
let apiToken = '';
let apiPortBound = API_DEFAULT_PORT;
let isQuitting = false;
let clipboardTimer: NodeJS.Timeout | null = null;
let lastClipboardDownload = '';
let mainWindowTrayHintShown = false;
let afterAllFired = false;
let afterAllTimer: NodeJS.Timeout | null = null;
let scheduleTimer: NodeJS.Timeout | null = null;
let lastUpdateInfo: UpdateInfo | null = null;
let trafficTracker: TrafficTracker | null = null;
let trafficTimer: NodeJS.Timeout | null = null;
let subscriptionManager: SubscriptionManager | null = null;
let feedTimer: NodeJS.Timeout | null = null;
let feedKickTimer: NodeJS.Timeout | null = null;
let updateTimer: NodeJS.Timeout | null = null;
let updateKickTimer: NodeJS.Timeout | null = null;
let trackerTimer: NodeJS.Timeout | null = null;
let webhookTimer: NodeJS.Timeout | null = null;
let cleanupTimer: NodeJS.Timeout | null = null;
let webhookOutboxInstance: WebhookOutbox | null = null;
let ruleHitStoreInstance: RuleHitStore | null = null;
let updateKicked = false;
let lastUpdateNotifiedVersion = '';
let apiAudit: ApiAuditEntry[] = [];

/** Translate using the language saved in settings (main-process menus/tray/notifications). */
function tr(text: string): string {
  return translate(text, loadSettings().language);
}

function isActiveTaskStatus(status: TaskStatus): boolean {
  return status === 'queued' || status === 'probing' || status === 'downloading' || status === 'merging';
}

/** Run the configured power/quit action once every unfinished task has settled. */
function maybeRunAfterAllAction(): void {
  if (afterAllTimer || afterAllFired || !taskRunner) return;
  const settings = loadSettings();
  if (settings.afterAllComplete === 'none') return;
  if (!isAllTasksSettledForPower(taskRunner.list())) return;
  afterAllTimer = setTimeout(() => {
    afterAllTimer = null;
    if (!taskRunner || afterAllFired) return;
    const latest = loadSettings();
    if (latest.afterAllComplete === 'none') return;
    if (!isAllTasksSettledForPower(taskRunner.list())) return;
    afterAllFired = true;
    const action = latest.afterAllComplete;
    log('afterAll action', action);
    if (action === 'quit') {
      app.quit();
      return;
    }
    const spec = buildAfterAllCommand(action);
    if (!spec) {
      logError('afterAll unsupported action', action);
      return;
    }
    try {
      const child = spawn(spec.command, spec.args, {
        windowsHide: true,
        stdio: 'ignore',
        detached: true,
      });
      child.on('error', (error) => logError('afterAll spawn failed', error));
      child.unref();
    } catch (error) {
      logError('afterAll failed', error);
    }
  }, 1500);
}

function currentSettings(): AppSettings {
  return loadSettings();
}

function handleTaskSettled(task: DownloadTask, _previousStatus: TaskStatus | undefined): void {
  if (task.status === 'completed') dispatchWebhookEvent('completed', task);
  else if (task.status === 'failed') dispatchWebhookEvent('failed', task);
  else if (task.status === 'paused') dispatchWebhookEvent('paused', task);
  else if (task.status === 'cancelled') dispatchWebhookEvent('cancelled', task);
  if (task.status !== 'completed') {
    if (task.status === 'failed') {
      void runPluginHook('onTaskFailed', task);
      runWorkflowsForTask(task, 'task_failed');
    }
    return;
  }
  void runPluginHook('onTaskCompleted', task);
  runWorkflowsForTask(task, 'task_completed');
  const settings = currentSettings();
  const mismatch = task.checksumStatus === 'mismatch';
  if (settings.notifyOnComplete && task.duplicateCount && task.duplicateCount > 0 && Notification.isSupported()) {
    try {
      new Notification({
        title: `${APP_NAME} ${tr('发现重复文件')}`,
        body:
          settings.language === 'en'
            ? `${task.filename} matches ${task.duplicateCount} earlier file(s) by SHA-256`
            : `${task.filename} 与已有文件内容相同（SHA-256）`,
      }).show();
    } catch {
      /* ignore */
    }
  }
  if (settings.notifyOnComplete && Notification.isSupported()) {
    const notification = new Notification({
      title: mismatch ? `${APP_NAME} ${tr('校验不匹配')}` : `${APP_NAME} ${tr('下载完成')}`,
      body: mismatch
        ? settings.language === 'en'
          ? `${task.filename}: SHA-256 does not match the expected value`
          : `${task.filename}：SHA-256 与期望值不一致`
        : task.filename,
    });
    notification.on('click', () => {
      showMainWindow();
      if (settings.openFolderOnComplete) {
        void shell.showItemInFolder(task.savePath);
      }
    });
    notification.show();
  }
  if (settings.openFolderOnComplete) {
    try {
      shell.showItemInFolder(task.savePath);
    } catch (error) {
      logError('open folder failed', task.savePath, error);
    }
  }
  maybeRunAfterAllAction();
}

function userDataDir(): string {
  const dir = path.join(app.getPath('userData'), 'LocalDM');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function settingsPath(): string {
  return path.join(userDataDir(), 'settings.json');
}

let ruleStoreInstance: RuleStore | null = null;
function getRuleStore(): RuleStore {
  if (!ruleStoreInstance) ruleStoreInstance = new RuleStore(rulesFilePath(userDataDir()));
  return ruleStoreInstance;
}

function trackerCachePath(): string {
  return path.join(userDataDir(), TRACKER_CACHE_FILE);
}

function readTrackerCache(): TrackerCache | null {
  try {
    const raw = JSON.parse(fs.readFileSync(trackerCachePath(), 'utf8')) as Partial<TrackerCache>;
    if (typeof raw.url !== 'string' || typeof raw.updatedAt !== 'string' || !Array.isArray(raw.trackers)) {
      return null;
    }
    return {
      url: raw.url,
      updatedAt: raw.updatedAt,
      trackers: raw.trackers.filter((item): item is string => typeof item === 'string'),
    };
  } catch {
    return null;
  }
}

function writeTrackerCache(cache: TrackerCache): void {
  const file = trackerCachePath();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** Manual trackers merged with the cached subscription (only when URL still matches). */
function effectiveBtTrackers(settings: AppSettings): string {
  const subscribeUrl = String(settings.btTrackerSubscribeUrl || '').trim();
  const cache = subscribeUrl ? readTrackerCache() : null;
  const subscribed = cache && cache.url === subscribeUrl ? cache.trackers : [];
  return mergeTrackerText(settings.btTrackers, subscribed);
}

let trackerRefreshPromise: Promise<{ url: string; updatedAt: string; count: number; updated: boolean }> | null = null;

/** Refresh the tracker subscription, reusing cache when fresher than btTrackerRefreshHours unless forced. */
function trackerCacheMaxAgeMs(): number {
  const hours = Math.max(1, Math.floor(Number(loadSettings().btTrackerRefreshHours ?? 24) || 24));
  return hours * 3600 * 1000;
}

function refreshTrackerSubscription(
  force = false,
): Promise<{ url: string; updatedAt: string; count: number; updated: boolean }> {
  if (trackerRefreshPromise) return trackerRefreshPromise;
  trackerRefreshPromise = (async () => {
    const url = String(loadSettings().btTrackerSubscribeUrl || '').trim();
    if (!url) throw new Error('未配置 Tracker 订阅地址');
    const cache = readTrackerCache();
    const fresh =
      cache &&
      cache.url === url &&
      Number.isFinite(Date.parse(cache.updatedAt)) &&
      Date.now() - Date.parse(cache.updatedAt) < trackerCacheMaxAgeMs();
    if (!force && fresh && cache) {
      return { url, updatedAt: cache.updatedAt, count: cache.trackers.length, updated: false };
    }
    const trackers = await fetchTrackerSubscription(url);
    const next: TrackerCache = { url, updatedAt: new Date().toISOString(), trackers };
    writeTrackerCache(next);
    if (taskRunner) taskRunner.updateDeps({ btTrackers: effectiveBtTrackers(loadSettings()) });
    return { url, updatedAt: next.updatedAt, count: trackers.length, updated: true };
  })();
  trackerRefreshPromise.finally(() => {
    trackerRefreshPromise = null;
  }).catch(() => undefined);
  return trackerRefreshPromise;
}

/** Independent periodic tracker-subscription refresh; interval comes from btTrackerRefreshHours (0 disables). */
function refreshTrackerTimer(): void {
  if (trackerTimer) {
    clearInterval(trackerTimer);
    trackerTimer = null;
  }
  const settings = loadSettings();
  const hours = Math.max(0, Math.min(168, Math.floor(Number(settings.btTrackerRefreshHours ?? 24) || 0)));
  if (!settings.btTrackerSubscribeUrl || hours <= 0) return;
  trackerTimer = setInterval(() => {
    void refreshTrackerSubscription(true).catch((error: unknown) =>
      logError('scheduled tracker refresh failed', error instanceof Error ? error.message : String(error)),
    );
  }, hours * 3600 * 1000);
  trackerTimer.unref?.();
}

async function runExpiredCleanup(force = false): Promise<CleanupResult> {
  const settings = loadSettings();
  const retentionDays = Math.max(1, Math.min(3650, Math.floor(Number(settings.cleanupRetentionDays ?? 30) || 30)));
  if ((!settings.cleanupEnabled && !force) || !taskRunner) {
    return { removed: 0, deletedFiles: 0, retentionDays };
  }
  const result = await taskRunner.cleanupExpiredTasks({
    retentionDays,
    deleteFiles: Boolean(settings.cleanupDeleteFiles),
  });
  if (result.removed) {
    log('cleanup expired tasks', result.removed, 'deletedFiles', result.deletedFiles);
    broadcastTasks();
  }
  return result;
}

function refreshCleanupTimer(): void {
  if (cleanupTimer) {
    clearInterval(cleanupTimer);
    cleanupTimer = null;
  }
  if (!loadSettings().cleanupEnabled) return;
  cleanupTimer = setInterval(() => {
    void runExpiredCleanup().catch((error: unknown) =>
      logError('scheduled cleanup failed', error instanceof Error ? error.message : String(error)),
    );
  }, 3600 * 1000);
  cleanupTimer.unref?.();
}

function getRuleHitStore(): RuleHitStore {
  if (!ruleHitStoreInstance) {
    ruleHitStoreInstance = new RuleHitStore(ruleHitsFilePath(userDataDir()));
  }
  return ruleHitStoreInstance;
}

function recordRuleHit(hit: Omit<import('../shared/rules').RuleHit, 'id' | 'at'>): void {
  try {
    getRuleHitStore().record(hit);
  } catch {
    /* hit history is best effort */
  }
}

function getWebhookOutbox(): WebhookOutbox {
  if (!webhookOutboxInstance) {
    webhookOutboxInstance = new WebhookOutbox(path.join(userDataDir(), 'webhook-outbox.json'), {
      secretProvider: () => loadSettings().webhookSecret || undefined,
    });
  }
  return webhookOutboxInstance;
}

function kickWebhookOutbox(): void {
  void getWebhookOutbox()
    .processDue()
    .catch((error: unknown) => logError('webhook outbox failed', error instanceof Error ? error.message : String(error)));
}

function startWebhookOutboxTimer(): void {
  if (webhookTimer) clearInterval(webhookTimer);
  webhookTimer = setInterval(() => {
    if (getWebhookOutbox().nextWakeUpAt() !== null) kickWebhookOutbox();
  }, 3000);
  webhookTimer.unref?.();
  kickWebhookOutbox();
}

let pluginManagerInstance: PluginManager | null = null;
let pluginSecurityKey = '';
let workflowStoreInstance: WorkflowStore | null = null;
let workflowEngineInstance: WorkflowEngine | null = null;
let remoteAccessInstance: RemoteAccessServer | null = null;
function workflowStore(): WorkflowStore {
  if (!workflowStoreInstance) workflowStoreInstance = new WorkflowStore(userDataDir());
  return workflowStoreInstance;
}
function workflowEngine(): WorkflowEngine {
  if (!workflowEngineInstance) {
    workflowEngineInstance = new WorkflowEngine({
      store: workflowStore(),
      getSettings: () => loadSettings(),
      ffmpegPath: () => resolveToolPath('ffmpeg', toolResolveOptions(loadSettings())).path,
      notify: (title, body) => {
        if (!Notification.isSupported()) return;
        try {
          new Notification({ title: title || `${APP_NAME} 工作流`, body }).show();
        } catch {
          /* ignore */
        }
      },
      pluginManager: getPluginManager(),
    });
  }
  return workflowEngineInstance;
}
function remoteAccess(): RemoteAccessServer {
  if (!remoteAccessInstance) {
    remoteAccessInstance = new RemoteAccessServer({
      userDataDir: userDataDir(),
      getSettings: () => loadSettings(),
      getTasks: () => taskRunner?.list() || [],
      addTask: async (input) => {
        if (!taskRunner) throw new Error('下载引擎尚未就绪');
        const task = await taskRunner.createTask({ url: input.url, title: input.title, startPaused: input.startPaused });
        broadcastTasks();
        return task;
      },
      pauseTask: async (id) => {
        if (!taskRunner) throw new Error('下载引擎尚未就绪');
        await taskRunner.pause(id);
        broadcastTasks();
      },
      resumeTask: async (id) => {
        if (!taskRunner) throw new Error('下载引擎尚未就绪');
        await taskRunner.resume(id);
        broadcastTasks();
      },
      retryTask: async (id) => {
        if (!taskRunner) throw new Error('下载引擎尚未就绪');
        await taskRunner.retryNow(id);
        broadcastTasks();
      },
      removeTask: async (id, deleteFiles) => {
        if (!taskRunner) throw new Error('下载引擎尚未就绪');
        await taskRunner.remove(id, deleteFiles);
        broadcastTasks();
      },
      version: () => app.getVersion(),
    });
  }
  return remoteAccessInstance;
}
async function syncRemoteAccess(settings: AppSettings): Promise<void> {
  const server = remoteAccessInstance;
  if (!settings.remoteAccessEnabled) {
    if (server?.running) await server.stop();
    return;
  }
  const instance = remoteAccess();
  const wantedPort = Number(settings.remoteAccessPort) || 37281;
  if (instance.running && instance.port === wantedPort) return;
  if (instance.running) await instance.stop();
  try {
    const port = await instance.start();
    log('remote access listening', `0.0.0.0:${port}`);
  } catch (error) {
    logError('remote access start failed', error instanceof Error ? error.message : String(error));
  }
}
function syncPluginSecurity(settings: AppSettings): void {
  const key = `${Boolean(settings.pluginsRequireSignature)}|${String(settings.pluginsTrustedKeys || '')}`;
  const manager = getPluginManager();
  manager.configureSecurity({
    requireSignature: Boolean(settings.pluginsRequireSignature),
    trustedKeys: String(settings.pluginsTrustedKeys || ''),
  });
  if (pluginSecurityKey && pluginSecurityKey !== key) manager.reload();
  pluginSecurityKey = key;
}
function pluginsDir(): string {
  return path.join(userDataDir(), 'plugins');
}
function getPluginManager(): PluginManager {
  if (!pluginManagerInstance) {
    const settings = loadSettings();
    pluginSecurityKey = `${Boolean(settings.pluginsRequireSignature)}|${String(settings.pluginsTrustedKeys || '')}`;
    pluginManagerInstance = new PluginManager(pluginsDir(), {
      requireSignature: Boolean(settings.pluginsRequireSignature),
      trustedKeys: String(settings.pluginsTrustedKeys || ''),
    });
    pluginManagerInstance.reload();
  }
  return pluginManagerInstance;
}
function runWorkflowsForTask(task: DownloadTask, kind: 'task_completed' | 'task_failed'): void {
  if (!loadSettings().workflowsEnabled) return;
  void workflowEngine()
    .handleTaskEvent(task, kind)
    .then((runs: WorkflowRun[]) => {
      if (runs.length) log('workflow runs', kind, runs.map((run) => `${run.workflowId}:${run.status}`).join(','));
    })
    .catch((error: unknown) => logError('workflow task event failed', error instanceof Error ? error.message : String(error)));
}

/** Queue a webhook delivery durably; the outbox retries failures with exponential backoff. */
function dispatchWebhookEvent(event: WebhookEvent, task: DownloadTask): void {
  const settings = loadSettings();
  const url = String(settings.webhookUrl || '').trim();
  if (!url) return;
  if (!isValidWebhookUrl(url)) {
    logError('webhook skipped: invalid url');
    return;
  }
  if (!eventEnabled(settings.webhookEvents, event)) return;
  try {
    getWebhookOutbox().enqueue(event, task, url);
    kickWebhookOutbox();
  } catch (error) {
    logError('webhook enqueue failed', event, error instanceof Error ? error.message : String(error));
  }
}

/** Run sandboxed plugins for a hook, apply copy/move/notify actions. */
async function runPluginHook(hook: PluginHook, task: DownloadTask): Promise<void> {
  if (!loadSettings().pluginsEnabled) return;
  const manager = getPluginManager();
  if (!manager.list().some((plugin) => plugin.enabled && plugin.hooks.includes(hook))) return;
  try {
    const actions = await manager.runHook(hook, task);
    if (!actions.length) return;
    const result = await applyPluginFileActions(task, actions);
    if (result.movedTo && taskRunner && task.status === 'completed') {
      taskRunner.relocateCompletedFile(task.id, result.movedTo);
      broadcastTasks();
    }
    for (const notice of result.notices) {
      if (Notification.isSupported()) {
        try {
          new Notification({ title: `${APP_NAME} 插件`, body: notice }).show();
        } catch {
          /* ignore */
        }
      }
    }
  } catch (error) {
    logError('plugin hook failed', hook, task.id, error instanceof Error ? error.message : String(error));
  }
}

function handleTaskCreated(task: DownloadTask): void {
  dispatchWebhookEvent('added', task);
  void runPluginHook('onTaskAdded', task);
}

function tokenPath(): string {
  return path.join(userDataDir(), 'api-token');
}

const SECRET_SETTING_KEYS = ['proxyPass', 'hfToken', 'hfCookie', 'webhookSecret'] as const;
const ENC_PREFIX = 'enc:v1:';

function encryptionAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable();
  } catch {
    return false;
  }
}

function encryptSecret(value: string): string {
  if (!value || value.startsWith(ENC_PREFIX) || !encryptionAvailable()) return value;
  try {
    return ENC_PREFIX + safeStorage.encryptString(value).toString('base64');
  } catch {
    return value;
  }
}

function decryptSecret(value: unknown): string {
  const text = String(value ?? '');
  if (!text.startsWith(ENC_PREFIX)) return text;
  if (!encryptionAvailable()) return '';
  try {
    return safeStorage.decryptString(Buffer.from(text.slice(ENC_PREFIX.length), 'base64'));
  } catch {
    return '';
  }
}

function loadSettings(): AppSettings {
  const fallbackDownloadDir = path.join(app.getPath('downloads'), 'LocalDM');
  try {
    const raw = fs.readFileSync(settingsPath(), 'utf8');
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const merged: AppSettings = {
      ...DEFAULT_SETTINGS,
      ...parsed,
      downloadDir: parsed.downloadDir || fallbackDownloadDir,
      apiPort: parsed.apiPort || API_DEFAULT_PORT,
    };
    for (const key of SECRET_SETTING_KEYS) {
      (merged as unknown as Record<string, unknown>)[key] = decryptSecret(parsed[key]);
    }
    return merged;
  } catch {
    return {
      ...DEFAULT_SETTINGS,
      downloadDir: fallbackDownloadDir,
      apiPort: API_DEFAULT_PORT,
    };
  }
}

function saveSettings(settings: AppSettings): void {
  // Secrets (proxy password, HF token/cookie) are stored encrypted with the OS keychain.
  const onDisk: Record<string, unknown> = { ...settings };
  for (const key of SECRET_SETTING_KEYS) {
    onDisk[key] = encryptSecret(String(settings[key] || ''));
  }
  const tmp = `${settingsPath()}.tmp`;
  const payload = JSON.stringify(onDisk, null, 2);
  try {
    fs.writeFileSync(tmp, payload, 'utf8');
    fs.renameSync(tmp, settingsPath());
  } catch {
    fs.writeFileSync(settingsPath(), payload, 'utf8');
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
  }
}

function applyProxyEnv(proxyUrl: string): void {
  const value = (proxyUrl || '').trim();
  const keys = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'] as const;
  if (value) {
    for (const key of keys) process.env[key] = value;
    process.env.NODE_USE_ENV_PROXY = '1';
  } else {
    for (const key of keys) delete process.env[key];
    delete process.env.NODE_USE_ENV_PROXY;
  }
}

async function applyProxySettings(proxyUrl: string, bypassDomains = ''): Promise<void> {
  applyProxyEnv(proxyUrl);
  try {
    await session.defaultSession.setProxy({
      proxyRules: (proxyUrl || '').trim() || 'direct://',
      proxyBypassRules: buildProxyBypassRules(bypassDomains),
    });
  } catch (error) {
    logError('apply proxy failed', error);
  }
}

/** Register global shortcuts from settings (empty string disables a slot). */
function applyGlobalShortcuts(settings: AppSettings): void {
  try {
    globalShortcut.unregisterAll();
  } catch {
    /* ignore */
  }
  if (process.env.LOCALDM_E2E) return;
  const register = (accelerator: string, handler: () => void): void => {
    const value = String(accelerator || '').trim();
    if (!value) return;
    try {
      const ok = globalShortcut.register(value, handler);
      if (!ok) log('global shortcut rejected', value);
    } catch (error) {
      logError('global shortcut failed', value, error);
    }
  };
  register(settings.hotkeyShowWindow, () => {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused()) {
      mainWindow.hide();
    } else {
      showMainWindow();
    }
  });
  register(settings.hotkeyPauseAll, () => {
    if (!taskRunner) return;
    const tasks = taskRunner.list();
    const anyRunning = tasks.some((task) => isActiveTaskStatus(task.status));
    void (anyRunning ? taskRunner.pauseAll() : taskRunner.resumeAll()).then(() => broadcastTasks());
  });
}

function applyAutoLaunch(enabled: boolean): void {
  try {
    // Electron 44+ types: openAsHidden is macOS-only / removed; Windows uses --hidden
    app.setLoginItemSettings({
      openAtLogin: !!enabled,
      args: ['--hidden'],
    });
    log('autoLaunch', enabled ? 'on' : 'off');
  } catch (error) {
    logError('autoLaunch failed', error);
  }
}

function ensureApiToken(): string {
  try {
    // An empty token file would lock every strict endpoint (empty === empty is rejected).
    const existing = fs.readFileSync(tokenPath(), 'utf8').trim();
    if (existing) return existing;
  } catch {
    /* fall through to create a new token */
  }
  const token = randomUUID().replace(/-/g, '');
  fs.writeFileSync(tokenPath(), token, { encoding: 'utf8', mode: 0o600 });
  return token;
}

let broadcastTimer: NodeJS.Timeout | null = null;

/** Coalesce task-list pushes: progress fires many times per second across workers. */
function broadcastTasks(): void {
  if (broadcastTimer) return;
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    if (!taskRunner) return;
    const list = taskRunner.list();
    updateSystemProgress(list);
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('tasks:updated', list);
  }, 120);
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function resolveAppIcon(): string {
  const resourcesPath =
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath || '';
  const candidates = [
    resourcesPath ? path.join(resourcesPath, 'icon.png') : '',
    resourcesPath ? path.join(resourcesPath, 'icon.ico') : '',
    path.join(app.getAppPath(), 'build', 'icon.png'),
    path.join(app.getAppPath(), 'build', 'icon.ico'),
    path.join(app.getAppPath(), 'icon.png'),
  ].filter(Boolean);
  return candidates.find((item) => fs.existsSync(item)) || candidates[0];
}

function resolveExtensionDir(): string {
  const resourcesPath =
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath || '';
  const candidates = [
    resourcesPath ? path.join(resourcesPath, 'extension') : '',
    path.join(app.getAppPath(), 'extension'),
  ].filter(Boolean);
  return (
    candidates.find((item) => fs.existsSync(path.join(item, 'manifest.json'))) || ''
  );
}

function formatRate(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s';
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  let value = bytesPerSec;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

/** Add whatever is currently on the clipboard as a download (tray menu action). */
function addFromClipboard(): void {
  void (async () => {
    try {
      const value = clipboard.readText() as string | Promise<string>;
      const text = (await Promise.resolve(value)) || '';
      const classified = classifyClipboardDownloadText(text);
      if (!classified || !taskRunner) {
        if (Notification.isSupported()) {
          new Notification({ title: APP_NAME, body: tr('剪贴板里没有可下载的链接') }).show();
        }
        return;
      }
      const task = await taskRunner.addFromCapture({ kind: classified.kind, url: classified.url, source: 'clipboard' });
      broadcastTasks();
      log('tray clipboard add', task.id, classified.url.slice(0, 80));
    } catch (error) {
      logError('tray clipboard add failed', error);
    }
  })();
}

function trayMenuTemplate(): Electron.MenuItemConstructorOptions[] {
  return [
    { label: tr('显示主窗口'), click: () => showMainWindow() },
    { label: tr('从剪贴板添加'), click: () => addFromClipboard() },
    { type: 'separator' },
    {
      label: tr('全部暂停'),
      click: () => {
        void taskRunner?.pauseAll().then(() => broadcastTasks());
      },
    },
    {
      label: tr('全部恢复'),
      click: () => {
        void taskRunner?.resumeAll().then(() => broadcastTasks());
      },
    },
    { type: 'separator' },
    { label: tr('退出 LocalDM'), click: () => app.quit() },
  ];
}

function refreshTrayMenu(): void {
  if (!tray || tray.isDestroyed()) return;
  tray.setContextMenu(Menu.buildFromTemplate(trayMenuTemplate()));
}

function createTray(): void {
  if (tray) return;
  const iconPath = resolveAppIcon();
  if (!fs.existsSync(iconPath)) {
    log('tray icon missing', iconPath);
    return;
  }
  const image = nativeImage.createFromPath(iconPath);
  tray = new Tray(image);
  tray.setToolTip(APP_NAME);
  refreshTrayMenu();
  tray.on('click', () => showMainWindow());
}

function buildAppMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: tr('文件'),
      submenu: [
        {
          label: tr('添加 URL…'),
          accelerator: 'CmdOrCtrl+N',
          click: () => {
            showMainWindow();
            mainWindow?.webContents.send('menu:action', 'add-url');
          },
        },
        {
          label: tr('打开下载目录'),
          click: () => {
            const dir = loadSettings().downloadDir;
            fs.mkdirSync(dir, { recursive: true });
            void shell.openPath(dir);
          },
        },
        { type: 'separator' },
        { role: 'quit', label: tr('退出') },
      ],
    },
    {
      label: tr('任务'),
      submenu: [
        {
          label: tr('全部暂停'),
          click: () => {
            void taskRunner?.pauseAll().then(() => broadcastTasks());
          },
        },
        {
          label: tr('全部恢复'),
          click: () => {
            void taskRunner?.resumeAll().then(() => broadcastTasks());
          },
        },
        {
          label: tr('清空已完成'),
          click: () => {
            void taskRunner?.clearFinished().then(() => broadcastTasks());
          },
        },
        {
          label: tr('清空失败'),
          click: () => {
            void taskRunner?.clearFailed().then(() => broadcastTasks());
          },
        },
      ],
    },
    {
      label: tr('下载'),
      submenu: [
        {
          label: tr('设置…'),
          click: () => {
            showMainWindow();
            mainWindow?.webContents.send('menu:action', 'settings');
          },
        },
        {
          label: tr('关于 LocalDM'),
          click: () => {
            showMainWindow();
            mainWindow?.webContents.send('menu:action', 'about');
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Refresh tray tooltip and Windows taskbar progress from the live task list. */
function updateSystemProgress(tasks: DownloadTask[]): void {
  let active = 0;
  let totalSpeed = 0;
  let doneBytes = 0;
  let totalBytes = 0;
  for (const task of tasks) {
    if (task.status === 'downloading' || task.status === 'merging' || task.status === 'probing') {
      active += 1;
      totalSpeed += task.speedBps || 0;
    }
    if (task.status === 'downloading' || task.status === 'merging' || task.status === 'paused' || task.status === 'queued') {
      doneBytes += task.doneBytes || 0;
      totalBytes += task.totalBytes || 0;
    }
  }
  try {
    if (tray && !tray.isDestroyed()) {
      tray.setToolTip(
        active > 0
          ? `${APP_NAME} · ${tr('下载中')} ${active} · ${formatRate(totalSpeed)}`
          : APP_NAME,
      );
    }
  } catch {
    /* ignore tray tooltip errors */
  }
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (active > 0 && totalBytes > 0) {
        mainWindow.setProgressBar(Math.min(1, Math.max(0, doneBytes / totalBytes)), { mode: 'normal' });
      } else if (active > 0) {
        mainWindow.setProgressBar(2, { mode: 'indeterminate' });
      } else {
        mainWindow.setProgressBar(-1);
      }
    }
  } catch {
    /* ignore taskbar progress errors */
  }
  refreshThumbarButtons();
}

function refreshScheduleTimer(): void {
  if (scheduleTimer) {
    clearTimeout(scheduleTimer);
    scheduleTimer = null;
  }
  const settings = loadSettings();
  if (taskRunner) taskRunner.setGlobalSpeedLimit(effectiveScheduledLimit(settings));
  const ms = msUntilScheduleChange(settings);
  if (ms && ms > 0) {
    scheduleTimer = setTimeout(() => {
      scheduleTimer = null;
      refreshScheduleTimer();
      broadcastTasks();
    }, Math.min(ms + 500, 2 ** 31 - 1));
    scheduleTimer.unref?.();
  }
}

let thumbarIcon: Electron.NativeImage | null = null;
let thumbarStateKey = '';

/** Windows taskbar thumbnail buttons: pause all, resume all, open download folder. */
function refreshThumbarButtons(): void {
  if (process.platform !== 'win32') return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  let icon = thumbarIcon;
  if (!icon) {
    const iconPath = resolveAppIcon();
    try {
      icon = fs.existsSync(iconPath)
        ? nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })
        : nativeImage.createEmpty();
    } catch {
      icon = nativeImage.createEmpty();
    }
    thumbarIcon = icon;
  }
  const tasks = taskRunner?.list() || [];
  const activeCount = tasks.filter(
    (task) => task.status === 'downloading' || task.status === 'probing' || task.status === 'merging',
  ).length;
  const resumableCount = tasks.filter((task) => task.status === 'paused' || task.status === 'failed').length;
  const key = `${activeCount > 0 ? 1 : 0}:${resumableCount > 0 ? 1 : 0}`;
  if (key === thumbarStateKey) return;
  thumbarStateKey = key;
  try {
    mainWindow.setThumbarButtons([
      {
        tooltip: tr('全部暂停'),
        icon,
        flags: activeCount > 0 ? ['enabled'] : ['disabled'],
        click: () => {
          void taskRunner?.pauseAll().then(() => broadcastTasks());
        },
      },
      {
        tooltip: tr('全部恢复'),
        icon,
        flags: resumableCount > 0 ? ['enabled'] : ['disabled'],
        click: () => {
          void taskRunner?.resumeAll().then(() => broadcastTasks());
        },
      },
      {
        tooltip: tr('打开下载目录'),
        icon,
        flags: ['enabled'],
        click: () => {
          const dir = loadSettings().downloadDir;
          fs.mkdirSync(dir, { recursive: true });
          void shell.openPath(dir);
        },
      },
    ]);
  } catch (error) {
    logError('setThumbarButtons failed', error);
  }
}

/** Windows Jump List with quick tasks. */
function refreshJumpList(): void {
  if (process.platform !== 'win32' || process.env.LOCALDM_E2E) return;
  try {
    const exe = process.execPath;
    const baseArgs = process.defaultApp && process.argv[1] ? [path.resolve(process.argv[1])] : [];
    const task = (title: string, flag: string) => ({
      type: 'task' as const,
      title,
      program: exe,
      args: [...baseArgs, flag].join(' '),
      iconPath: resolveAppIcon(),
      iconIndex: 0,
    });
    app.setJumpList([
      {
        type: 'custom',
        name: APP_NAME,
        items: [
          task(tr('添加下载'), '--new-task'),
          task(tr('打开下载目录'), '--open-downloads'),
          task(tr('设置'), '--settings'),
        ],
      },
    ]);
  } catch (error) {
    logError('setJumpList failed', error);
  }
}

function sendMenuActionWhenReady(action: 'add-url' | 'settings' | 'about'): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const send = (): void => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('menu:action', action);
  };
  if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send);
  else send();
}

/** Handle command-line actions coming from Jump List entries. Returns true when an action ran. */
function handleLaunchFlags(argv: string[]): boolean {
  const has = (flag: string): boolean => argv.includes(flag);
  if (has('--open-downloads')) {
    const dir = loadSettings().downloadDir;
    try {
      fs.mkdirSync(dir, { recursive: true });
      void shell.openPath(dir);
    } catch {
      /* ignore */
    }
    return true;
  }
  if (has('--new-task')) {
    showMainWindow();
    sendMenuActionWhenReady('add-url');
    return true;
  }
  if (has('--settings')) {
    showMainWindow();
    sendMenuActionWhenReady('settings');
    return true;
  }
  return false;
}

function pushApiAudit(entry: ApiAuditEntry): void {
  apiAudit.push(entry);
  if (apiAudit.length > 200) apiAudit = apiAudit.slice(-200);
  try {
    log('api', entry.method, entry.path, String(entry.status));
  } catch {
    /* ignore */
  }
}

function emptyTrafficSnapshot(): TrafficSnapshot {
  return { totalBytes: 0, todayBytes: 0, byDay: [], activeBps: 0, globalSamples: [], taskSamples: {} };
}

/** Start periodic stats sampling and push snapshots to the renderer. */
function startTrafficSampler(): void {
  if (trafficTimer) clearInterval(trafficTimer);
  trafficTracker = new TrafficTracker(path.join(userDataDir(), 'traffic-stats.json'));
  trafficTimer = setInterval(() => {
    if (!taskRunner || !trafficTracker) return;
    trafficTracker.sample(taskRunner.list());
    const snapshot = trafficTracker.snapshot();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('traffic:updated', snapshot);
    }
  }, 2000);
  trafficTimer.unref?.();
}

function startSubscriptionPolling(): void {
  if (feedTimer) clearInterval(feedTimer);
  if (feedKickTimer) clearTimeout(feedKickTimer);
  subscriptionManager = new SubscriptionManager(path.join(userDataDir(), 'subscriptions.json'), {
    fetchText: (url, timeoutMs) => fetchFeedText(url, timeoutMs),
    addTask: async (url, options) => {
      if (!taskRunner) throw new Error('[RSS] runner not ready');
      const task = await taskRunner.addFromCapture({
        kind: 'direct',
        url,
        title: options.title,
        saveDir: options.saveDir,
        priority: options.priority,
        mediaQuality: options.mediaQuality,
        source: 'rss',
      });
      broadcastTasks();
      return task;
    },
    onUpdated: (feeds) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('subscriptions:updated', feeds);
      }
    },
  });
  feedTimer = setInterval(() => {
    void subscriptionManager?.tick();
  }, 60_000);
  feedTimer.unref?.();
  if (!process.env.LOCALDM_E2E) {
    feedKickTimer = setTimeout(() => {
      void subscriptionManager?.tick();
    }, 15_000);
    feedKickTimer.unref?.();
  }
}

async function fetchUpdateForChannel(channel: UpdateChannel): Promise<UpdateInfo> {
  const fetchImpl: UpdateFetchLike = (input, init) =>
    net.fetch(input, init as Parameters<typeof net.fetch>[1]);
  return fetchLatestRelease(fetchImpl, app.getVersion(), 15000, channel);
}

/** Download an update asset and verify its published checksum; shared by manual and background flows. */
async function performUpdateDownload(asset: UpdateAsset, info: UpdateInfo | null): Promise<UpdateDownloadResult> {
  if (!isAllowedUpdateUrl(asset.url)) throw new Error('[IPC] 更新下载地址不在允许范围内');
  const fetchImpl: UpdateFetchLike = (input, init) =>
    net.fetch(input, init as Parameters<typeof net.fetch>[1]);
  const send = (progress: UpdateProgress): void => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update:progress', progress);
    }
  };
  try {
    const updatesDir = path.join(userDataDir(), 'updates');
    const filePath = await downloadUpdateAsset(fetchImpl, asset, updatesDir, send);
    send({
      kind: 'update',
      stage: 'verifying',
      fileName: asset.name,
      receivedBytes: 0,
      totalBytes: 0,
      percent: 100,
    });
    let expected: string | null = null;
    if (info?.checksumAsset) {
      const checksumAsset = info.assets.find((a) => a.name === info.checksumAsset);
      if (checksumAsset && isAllowedUpdateUrl(checksumAsset.url)) {
        const text = await fetchTextAsset(fetchImpl, checksumAsset);
        expected = extractChecksumForAsset(text, asset.name);
      }
    }
    const sha256 = await sha256FileHex(filePath);
    if (expected && expected !== sha256) {
      await fsp.rm(filePath, { force: true }).catch(() => undefined);
      throw new Error('[Update] SHA-256 校验失败，安装包已删除');
    }
    const size = (await fsp.stat(filePath)).size;
    send({
      kind: 'update',
      stage: 'done',
      fileName: asset.name,
      receivedBytes: size,
      totalBytes: size,
      percent: 100,
    });
    return { path: filePath, sha256, size, verified: Boolean(expected), portable: isPortableAssetName(asset.name) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    send({
      kind: 'update',
      stage: 'error',
      fileName: asset.name,
      receivedBytes: 0,
      totalBytes: 0,
      percent: 0,
      message,
    });
    throw error;
  }
}

/** Background update check: notify once per version and auto-download when enabled. */
async function runBackgroundUpdateCheck(): Promise<void> {
  if (process.env.LOCALDM_E2E) return;
  const settings = loadSettings();
  if (!settings.updateAutoCheck) return;
  try {
    const info = await fetchUpdateForChannel(settings.updateChannel);
    lastUpdateInfo = info;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update:available', info);
    }
    if (!info.hasUpdate || info.latestVersion === lastUpdateNotifiedVersion) return;
    lastUpdateNotifiedVersion = info.latestVersion;
    if (Notification.isSupported()) {
      try {
        new Notification({
          title: `${APP_NAME} ${tr('发现新版本')}`,
          body: `v${info.latestVersion}`,
        }).show();
      } catch {
        /* ignore */
      }
    }
    if (settings.updateAutoDownload) {
      const asset = pickInstallerAsset(info.assets);
      if (asset) {
        try {
          const result = await performUpdateDownload(asset, info);
          if (Notification.isSupported()) {
            new Notification({
              title: `${APP_NAME} ${tr('更新安装包已下载')}`,
              body: result.portable
                ? tr('便携版请退出后手动替换')
                : tr('可在关于页打开安装包'),
            }).show();
          }
        } catch (error) {
          logError('background update download failed', error);
        }
      }
    }
  } catch (error) {
    log('background update check failed', error instanceof Error ? error.message : String(error));
  }
}

/** (Re)arm the periodic background update check according to settings. */
function refreshUpdateAutoTimer(): void {
  if (updateTimer) {
    clearInterval(updateTimer);
    updateTimer = null;
  }
  if (process.env.LOCALDM_E2E) return;
  const settings = loadSettings();
  if (!settings.updateAutoCheck) return;
  updateTimer = setInterval(() => {
    void runBackgroundUpdateCheck();
  }, 6 * 60 * 60 * 1000);
  updateTimer.unref?.();
  if (!updateKicked) {
    updateKicked = true;
    updateKickTimer = setTimeout(() => {
      void runBackgroundUpdateCheck();
    }, 15_000);
    updateKickTimer.unref?.();
  }
}

function createWindow(): void {
  const iconPath = resolveAppIcon();
  // Auto-launch uses --hidden: stay in tray until user opens the window.
  const startHidden =
    process.argv.includes('--hidden') &&
    loadSettings().autoLaunch &&
    loadSettings().minimizeToTray;
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 720,
    minWidth: 880,
    minHeight: 560,
    show: !startHidden,
    autoHideMenuBar: true,
    title: APP_NAME,
    backgroundColor: '#F2F2F7',
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (!startHidden) mainWindow?.show();
  });
  mainWindow.on('close', (event) => {
    if (currentSettings().minimizeToTray && !isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
      if (!mainWindowTrayHintShown) {
        mainWindowTrayHintShown = true;
        try {
          if (Notification.isSupported()) {
            const n = new Notification({
              title: `${APP_NAME} 仍在运行`,
              body: '已最小化到托盘。双击托盘图标或从菜单「显示主窗口」再打开。',
            });
            n.show();
          }
        } catch (error) {
          logError('tray hint failed', error);
        }
      }
    }
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  const distIndex = path.join(app.getAppPath(), 'dist/index.html');
  if (process.env.VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else if (fs.existsSync(distIndex)) {
    void mainWindow.loadFile(distIndex);
  } else if (isDev) {
    void mainWindow.loadURL('http://127.0.0.1:5173');
  } else {
    void mainWindow.loadFile(distIndex);
  }
}

function normalizeSettings(raw: Partial<AppSettings>): AppSettings {
  const base = { ...loadSettings(), ...raw };
  const clamped = clampRunnerSettings(base);
  return {
    ...base,
    ...clamped,
    globalSpeedLimitBps: Math.max(0, Math.floor(base.globalSpeedLimitBps || 0)),
    apiPort: Math.min(65535, Math.max(1024, Math.floor(base.apiPort || API_DEFAULT_PORT))),
    theme: base.theme === 'light' || base.theme === 'dark' ? base.theme : 'follow',
    downloadDir: String(base.downloadDir || '').trim() || loadSettings().downloadDir,
    notifyOnComplete: Boolean(base.notifyOnComplete),
    openFolderOnComplete: Boolean(base.openFolderOnComplete),
    ytdlpPath: String(base.ytdlpPath || ''),
    ffmpegPath: String(base.ffmpegPath || ''),
    defaultMediaQuality: base.defaultMediaQuality || 'best',
    httpProxy: String(base.httpProxy || '').trim(),
    proxyType:
      base.proxyType === 'https' || base.proxyType === 'socks5' || base.proxyType === 'socks4'
        ? base.proxyType
        : 'http',
    proxyHost: String(base.proxyHost || '').trim(),
    proxyPort: String(base.proxyPort || '').trim(),
    proxyUser: String(base.proxyUser || ''),
    proxyPass: String(base.proxyPass || ''),
    autoLaunch: Boolean(base.autoLaunch),
    archiveOnComplete: Boolean(base.archiveOnComplete),
    archiveDir: String(base.archiveDir || '').trim(),
    postExtractArchive: Boolean(base.postExtractArchive),
    postExtractDir: String(base.postExtractDir || '').trim(),
    postTranscodeEnabled: Boolean(base.postTranscodeEnabled),
    postTranscodeTarget: isTranscodeTarget(base.postTranscodeTarget) ? base.postTranscodeTarget : 'mp4',
    postTranscodeHardware: base.postTranscodeHardware === 'off' ? 'off' : 'auto',
    cleanupEnabled: Boolean(base.cleanupEnabled),
    cleanupRetentionDays: Math.max(1, Math.min(3650, Math.floor(Number(base.cleanupRetentionDays ?? 30) || 30))),
    cleanupDeleteFiles: Boolean(base.cleanupDeleteFiles),
    btTrackerRefreshHours: Math.max(0, Math.min(168, Math.floor(Number(base.btTrackerRefreshHours ?? 24) || 0))),
    afterAllComplete: isValidAfterAllAction(base.afterAllComplete) ? base.afterAllComplete : 'none',
    duplicatePolicy: (['ask', 'skip', 'copy', 'overwrite'] as DuplicatePolicy[]).includes(
      base.duplicatePolicy as DuplicatePolicy,
    )
      ? (base.duplicatePolicy as DuplicatePolicy)
      : 'ask',
    scheduleEnabled: Boolean(base.scheduleEnabled),
    scheduleStart: /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(base.scheduleStart || ''))
      ? String(base.scheduleStart)
      : '09:00',
    scheduleEnd: /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(base.scheduleEnd || ''))
      ? String(base.scheduleEnd)
      : '18:00',
    scheduleLimitBps: Math.max(0, Math.floor(Number(base.scheduleLimitBps) || 0)),
    language: base.language === 'en' ? 'en' : 'zh',
    updateChannel: base.updateChannel === 'prerelease' ? 'prerelease' : 'stable',
    updateAutoCheck: base.updateAutoCheck !== false,
    updateAutoDownload: Boolean(base.updateAutoDownload),
    mediaSubtitles: Boolean(base.mediaSubtitles),
    mediaThumbnail: Boolean(base.mediaThumbnail),
    mediaAudioFormat: isMediaAudioFormat(base.mediaAudioFormat) ? base.mediaAudioFormat : '',
    proxyBypassDomains: String(base.proxyBypassDomains || '').trim(),
    apiReadOnly: Boolean(base.apiReadOnly),
    hotkeyShowWindow: String(base.hotkeyShowWindow || '').trim(),
    hotkeyPauseAll: String(base.hotkeyPauseAll || '').trim(),
    onboardingDone: Boolean(base.onboardingDone),
    reduceTransparency: Boolean(base.reduceTransparency),
    maxRetryCount: Math.max(0, Math.min(10, Math.floor(base.maxRetryCount ?? 2))),
    retryDelayMs: Math.max(0, Math.floor(base.retryDelayMs ?? 3000)),
    hfCookie: String(base.hfCookie || ''),
    hfToken: String(base.hfToken || ''),
    siteHeaders: (() => {
      const parsed = parseSiteHeaders(base.siteHeaders);
      if (raw.siteHeaders !== undefined && parsed.errors.length) {
        throw new Error(`站点请求头无效：${parsed.errors.join('；')}`);
      }
      return Object.keys(parsed.map).length ? JSON.stringify(parsed.map) : '';
    })(),
    minimizeToTray: Boolean(base.minimizeToTray),
    requireApiToken: Boolean(base.requireApiToken),
    aria2cPath: String(base.aria2cPath || ''),
    enableBt: base.enableBt !== false,
    btTrackers: String(base.btTrackers || ''),
    btTrackerSubscribeUrl: String(base.btTrackerSubscribeUrl || '').trim(),
    btMetadataTimeoutSec: Math.max(
      0,
      Math.min(3600, Math.floor(base.btMetadataTimeoutSec ?? 180)),
    ),
    btSeedRatio: Math.max(0, Math.min(100, Number(base.btSeedRatio ?? 0) || 0)),
    btSeedTimeMin: Math.max(0, Math.min(10080, Math.floor(Number(base.btSeedTimeMin ?? 0) || 0))),
    btUploadLimitBps: Math.max(0, Math.floor(Number(base.btUploadLimitBps ?? 0) || 0)),
    btSelectFiles: String(base.btSelectFiles || '').trim(),
    webhookUrl: String(base.webhookUrl || '').trim(),
    webhookSecret: String(base.webhookSecret || ''),
    webhookEvents: String(base.webhookEvents || 'completed,failed').trim(),
    pluginsEnabled: base.pluginsEnabled !== false,
    pluginsRequireSignature: Boolean(base.pluginsRequireSignature),
    pluginsTrustedKeys: String(base.pluginsTrustedKeys || '').trim(),
    workflowsEnabled: base.workflowsEnabled !== false,
    workflowCommandWhitelist: String(base.workflowCommandWhitelist || '').trim(),
    remoteAccessEnabled: Boolean(base.remoteAccessEnabled),
    remoteAccessPort: Math.min(
      65535,
      Math.max(1024, Math.floor(Number(base.remoteAccessPort ?? 37281) || 37281)),
    ),
    remoteAccessAllowPublic: Boolean(base.remoteAccessAllowPublic),
    systemTakeoverEnabled: Boolean(base.systemTakeoverEnabled),
    clipboardTakeoverEnabled: Boolean(base.clipboardTakeoverEnabled),
    downloadMode:
      base.downloadMode === 'default' ||
      base.downloadMode === 'turbo' ||
      base.downloadMode === 'balanced' ||
      base.downloadMode === 'adaptive'
        ? base.downloadMode
        : 'adaptive',
    adaptiveDegrade: base.adaptiveDegrade !== false,
    cookieBrowser:
      base.cookieBrowser === 'chrome' ||
      base.cookieBrowser === 'edge' ||
      base.cookieBrowser === 'firefox' ||
      base.cookieBrowser === 'twinkstar'
        ? base.cookieBrowser
        : '',
    cookieFile: String(base.cookieFile || '').trim(),
    askVideoQuality: Boolean(base.askVideoQuality),
    useNativeHls: base.useNativeHls !== false,
    accent:
      base.accent === 'purple' ||
      base.accent === 'pink' ||
      base.accent === 'orange' ||
      base.accent === 'green' ||
      base.accent === 'teal' ||
      base.accent === 'indigo' ||
      base.accent === 'graphite'
        ? base.accent
        : 'blue',
  };
}

async function applySettingsToRunner(runner: TaskRunner, next: AppSettings): Promise<void> {
  const composedProxy = effectiveHttpProxy(next);
  const normalized: AppSettings = { ...next, httpProxy: composedProxy };
  saveSettings(normalized);
  await applyProxySettings(composedProxy, normalized.proxyBypassDomains);
  applyAutoLaunch(normalized.autoLaunch);
  runner.updateDeps({
    downloadDir: normalized.downloadDir,
    maxConnections: normalized.maxConnections,
    maxConnectionsPerServer: normalized.maxConnectionsPerServer,
    minSegmentBytes: normalized.minSegmentBytes,
    maxConcurrentTasks: normalized.maxConcurrentTasks,
    globalSpeedLimitBps: effectiveScheduledLimit(normalized),
    ytdlpPath: normalized.ytdlpPath,
    ffmpegPath: normalized.ffmpegPath,
    defaultMediaQuality: normalized.defaultMediaQuality,
    mediaSubtitles: normalized.mediaSubtitles,
    mediaThumbnail: normalized.mediaThumbnail,
    mediaAudioFormat: normalized.mediaAudioFormat,
    httpProxy: composedProxy,
    proxyBypassDomains: normalized.proxyBypassDomains,
    maxRetryCount: normalized.maxRetryCount,
    retryDelayMs: normalized.retryDelayMs,
    hfCookie: normalized.hfCookie,
    hfToken: normalized.hfToken,
    siteHeaders: normalized.siteHeaders,
    aria2cPath: normalized.aria2cPath,
    enableBt: normalized.enableBt,
    btTrackers: effectiveBtTrackers(normalized),
    btMetadataTimeoutSec: normalized.btMetadataTimeoutSec,
    btSeedRatio: normalized.btSeedRatio,
    btSeedTimeMin: normalized.btSeedTimeMin,
    btUploadLimitBps: normalized.btUploadLimitBps,
    btSelectFiles: normalized.btSelectFiles,
    pluginsEnabled: normalized.pluginsEnabled,
    adaptiveDegrade: normalized.adaptiveDegrade,
    cookieBrowser: normalized.cookieBrowser,
    cookieFile: normalized.cookieFile,
    askVideoQuality: normalized.askVideoQuality,
    useNativeHls: normalized.useNativeHls,
    downloadMode: normalized.downloadMode,
    archiveOnComplete: normalized.archiveOnComplete,
    archiveDir: normalized.archiveDir,
    postExtractArchive: normalized.postExtractArchive,
    postExtractDir: normalized.postExtractDir,
    postTranscodeEnabled: normalized.postTranscodeEnabled,
    postTranscodeTarget: normalized.postTranscodeTarget,
    postTranscodeHardware: normalized.postTranscodeHardware,
    appRoot: app.getAppPath(),
  });
  syncPluginSecurity(normalized);
  await syncRemoteAccess(normalized);
  scheduleTimer && clearTimeout(scheduleTimer);
  scheduleTimer = null;
  refreshScheduleTimer();
  refreshTrackerTimer();
  refreshCleanupTimer();
  applyGlobalShortcuts(normalized);
  refreshUpdateAutoTimer();
  buildAppMenu();
  refreshTrayMenu();
  refreshThumbarButtons();
  if (normalized.btTrackerSubscribeUrl) {
    void refreshTrackerSubscription(false).catch((error: unknown) =>
      logError('tracker subscription refresh failed', error instanceof Error ? error.message : String(error)),
    );
  }
}

/** Report completion via system notification; strings follow the saved UI language. */
function notifyTaskEvent(kind: 'complete' | 'mismatch' | 'captured', body: string): void {
  if (!Notification.isSupported()) return;
  const title =
    kind === 'mismatch'
      ? `${APP_NAME} ${tr('校验不匹配')}`
      : kind === 'captured'
        ? `${APP_NAME} ${tr('已接管下载')}`
        : `${APP_NAME} ${tr('下载完成')}`;
  const n = new Notification({ title, body });
  n.show();
}

/** Resolve options for external tool detection/installation. */
function toolResolveOptions(settings: AppSettings) {
  return {
    appRoot: app.getAppPath(),
    userDataDir: userDataDir(),
    settings: {
      ytdlpPath: settings.ytdlpPath,
      ffmpegPath: settings.ffmpegPath,
      aria2cPath: settings.aria2cPath,
    },
  };
}

function registerIpc(runner: TaskRunner): void {
  ipcMain.handle('app:getBootstrap', async () => {
    const settings = loadSettings();
    const token = ensureApiToken();
    return {
      appName: APP_NAME,
      settings,
      health: {
        apiPort: apiServer?.port || settings.apiPort,
        tokenRequired: settings.requireApiToken,
        ytdlpAvailable:
          resolveToolPath('yt-dlp', toolResolveOptions(settings)).source !== 'missing',
        ffmpegAvailable:
          resolveToolPath('ffmpeg', toolResolveOptions(settings)).source !== 'missing',
        aria2cAvailable:
          resolveToolPath('aria2c', toolResolveOptions(settings)).source !== 'missing',
        systemTakeoverEnabled: Boolean(settings.systemTakeoverEnabled),
      },
      tokenPreview: `${token.slice(0, 4)}…`,
      apiToken: token,
      userDataDir: userDataDir(),
      about: {
        version: app.getVersion(),
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        platform: process.platform,
        userDataDir: userDataDir(),
        appPath: app.getAppPath(),
        apiPort: apiPortBound,
        httpProxy: settings.httpProxy || '（直连）',
        disclaimer: '',
        extensionPath: resolveExtensionDir() || '（未打包，请手动加载项目 extension/）',
        downloadMode: settings.downloadMode,
      },
    };
  });

  ipcMain.handle('app:saveSettings', async (_event, partial: Partial<AppSettings>) => {
    const next = normalizeSettings(partial);
    await applySettingsToRunner(runner, next);
    if (next.systemTakeoverEnabled && next.clipboardTakeoverEnabled) {
      startClipboardTakeoverMonitor();
    } else {
      stopClipboardTakeoverMonitor();
    }
    return next;
  });

  ipcMain.handle('app:getTheme', async () => loadSettings().theme);
  ipcMain.handle('app:getExtensionStatus', async () => {
    const extensionDir = resolveExtensionDir();
    return {
      extensionDir: extensionDir || null,
      manifestExists: Boolean(extensionDir && fs.existsSync(path.join(extensionDir, 'manifest.json'))),
    };
  });
  ipcMain.handle('app:copyText', async (_event, text: string) => {
    if (typeof text !== 'string') return false;
    clipboard.writeText(text);
    return true;
  });

  ipcMain.handle('shell:showItemInFolder', async (_event, targetPath: string) => {
    if (typeof targetPath !== 'string' || !targetPath) throw new Error('[IPC] path required');
    shell.showItemInFolder(targetPath);
  });
  ipcMain.handle('shell:openPath', async (_event, targetPath: string) => {
    if (typeof targetPath !== 'string' || !targetPath) throw new Error('[IPC] path required');
    await shell.openPath(targetPath);
  });

  ipcMain.handle('tasks:list', async () => runner.list());
  ipcMain.handle('rules:list', async () => getRuleStore().list());
  ipcMain.handle('rules:save', async (_event, rule: DownloadRule) => {
    const result = getRuleStore().upsert(rule);
    runner.updateDeps({ rules: result.rules });
    return result;
  });
  ipcMain.handle('rules:remove', async (_event, id: string) => {
    if (typeof id !== 'string' || !id) throw new Error('[IPC] rule id required');
    const ok = getRuleStore().remove(id);
    runner.updateDeps({ rules: getRuleStore().list() });
    return ok;
  });
  ipcMain.handle('rules:saveAll', async (_event, rules: unknown) => {
    const next = getRuleStore().saveAll(rules);
    runner.updateDeps({ rules: next });
    return next;
  });
  ipcMain.handle('rules:reorder', async (_event, ids: string[]) => {
    if (!Array.isArray(ids)) throw new Error('[IPC] rule ids required');
    const next = getRuleStore().reorder(ids.filter((id): id is string => typeof id === 'string'));
    runner.updateDeps({ rules: next });
    return next;
  });
  ipcMain.handle('rules:listHits', async () => getRuleHitStore().list());
  ipcMain.handle('plugins:list', async (): Promise<PluginInfo[]> => getPluginManager().list());
  ipcMain.handle('bt:updateTrackers', async () => refreshTrackerSubscription(true));
  ipcMain.handle('plugins:reload', async (): Promise<PluginInfo[]> => getPluginManager().reload());
  ipcMain.handle('plugins:setEnabled', async (_event, id: string, enabled: boolean): Promise<PluginInfo[]> => {
    if (typeof id !== 'string' || !id) throw new Error('[IPC] plugin id required');
    return getPluginManager().setEnabled(id, Boolean(enabled));
  });
  ipcMain.handle('webhooks:list', async (): Promise<WebhookDeliveryInfo[]> =>
    getWebhookOutbox().list() as WebhookDeliveryInfo[],
  );
  ipcMain.handle('webhooks:replay', async (_event, id: string): Promise<WebhookDeliveryInfo | null> => {
    if (typeof id !== 'string' || !id) throw new Error('[IPC] delivery id required');
    const record = getWebhookOutbox().replay(id);
    if (record) kickWebhookOutbox();
    return record as WebhookDeliveryInfo | null;
  });
  ipcMain.handle('webhooks:remove', async (_event, id: string): Promise<boolean> => {
    if (typeof id !== 'string' || !id) throw new Error('[IPC] delivery id required');
    return getWebhookOutbox().remove(id);
  });
  ipcMain.handle('maintenance:cleanup', async (): Promise<CleanupResult> => runExpiredCleanup(true));
  ipcMain.handle('plugins:openDir', async () => {
    const dir = pluginsDir();
    fs.mkdirSync(dir, { recursive: true });
    await shell.openPath(dir);
  });
  ipcMain.handle('plugins:audit', async (_event, limit?: number) =>
    getPluginManager().getAuditLog(typeof limit === 'number' && Number.isFinite(limit) ? limit : 100),
  );
  ipcMain.handle('diagnostics:run', async (): Promise<DiagnosticsReport> => {
    const settings = loadSettings();
    return runEnvironmentDiagnostics({
      appRoot: app.getAppPath(),
      version: app.getVersion(),
      settings,
      listTools: () => listTools(toolResolveOptions(settings)),
      apiPort: apiPortBound,
      apiRunning: Boolean(apiServer && apiPortBound > 0),
    });
  });
  ipcMain.handle('tasks:repair', async (_event, taskId: string, action: string) => {
    if (typeof taskId !== 'string' || !taskId) throw new Error('[IPC] taskId required');
    if (action !== 'retry' && action !== 'retry_no_proxy' && action !== 'switch_mirror') {
      throw new Error('[IPC] invalid repair action');
    }
    const task = await runner.repairTask(taskId, action);
    broadcastTasks();
    return runner.get(taskId) || task;
  });
  ipcMain.handle('tasks:cancelPostProcess', async (_event, taskId: string) => {
    if (typeof taskId !== 'string' || !taskId) throw new Error('[IPC] taskId required');
    const ok = runner.cancelPostProcess(taskId);
    if (ok) broadcastTasks();
    return ok;
  });
  ipcMain.handle('tasks:retryPostProcess', async (_event, taskId: string) => {
    if (typeof taskId !== 'string' || !taskId) throw new Error('[IPC] taskId required');
    const task = await runner.retryPostProcess(taskId);
    broadcastTasks();
    return runner.get(taskId) || task;
  });
  ipcMain.handle('workflows:list', async () => workflowStore().list());
  ipcMain.handle('workflows:save', async (_event, workflow: unknown) => {
    if (!workflow || typeof workflow !== 'object') throw new Error('[IPC] workflow object required');
    const saved = workflowStore().upsert(workflow);
    if (loadSettings().workflowsEnabled) workflowEngine().start();
    return { workflow: saved, workflows: workflowStore().list() };
  });
  ipcMain.handle('workflows:remove', async (_event, id: string) => {
    if (typeof id !== 'string' || !id) throw new Error('[IPC] workflow id required');
    return workflowStore().remove(id);
  });
  ipcMain.handle('workflows:setEnabled', async (_event, id: string, enabled: boolean) => {
    if (typeof id !== 'string' || !id) throw new Error('[IPC] workflow id required');
    workflowStore().setEnabled(id, Boolean(enabled));
    if (loadSettings().workflowsEnabled) workflowEngine().start();
    return workflowStore().list();
  });
  ipcMain.handle('workflows:import', async () => {
    const result = await dialog.showOpenDialog({
      title: tr('导入工作流'),
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const raw = await fsp.readFile(result.filePaths[0], 'utf8');
    const workflows = workflowStore().importJson(raw, { replace: false });
    if (loadSettings().workflowsEnabled) workflowEngine().start();
    return { imported: workflows.length, workflows: workflowStore().list() };
  });
  ipcMain.handle('workflows:export', async (_event, ids?: string[]) => {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
    const result = await dialog.showSaveDialog({
      title: tr('导出工作流'),
      defaultPath: path.join(app.getPath('documents'), `LocalDM-workflows-${stamp}.json`),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return null;
    const selected = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : undefined;
    await fsp.writeFile(result.filePath, workflowStore().exportJson(selected && selected.length ? selected : undefined), 'utf8');
    return result.filePath;
  });
  ipcMain.handle('workflows:testRun', async (_event, id: string) => {
    if (typeof id !== 'string' || !id) throw new Error('[IPC] workflow id required');
    return workflowEngine().testRun(id);
  });
  ipcMain.handle('workflows:runs', async (_event, workflowId?: string) =>
    workflowStore().listRuns(typeof workflowId === 'string' && workflowId ? workflowId : undefined, 100),
  );
  ipcMain.handle('remote:status', async (): Promise<RemoteAccessStatus> => remoteAccess().status());
  ipcMain.handle('remote:setEnabled', async (_event, enabled: boolean): Promise<RemoteAccessStatus> => {
    const next = normalizeSettings({ ...loadSettings(), remoteAccessEnabled: Boolean(enabled) });
    await applySettingsToRunner(runner, next);
    return remoteAccess().status();
  });
  ipcMain.handle('remote:createPairing', async (_event, options?: { scope?: RemoteScope; ttlMinutes?: number; sessionMinutes?: number }): Promise<RemotePairingPayload> => {
    if (!remoteAccess().running) {
      if (!loadSettings().remoteAccessEnabled) throw new Error('请先打开局域网远程访问开关');
      await syncRemoteAccess(loadSettings());
    }
    return remoteAccess().createPairing({
      scope: options?.scope,
      ttlMinutes: options?.ttlMinutes,
      sessionMinutes: options?.sessionMinutes,
    });
  });
  ipcMain.handle('remote:revokeSession', async (_event, id: string): Promise<RemoteAccessStatus> => {
    if (typeof id !== 'string' || !id) throw new Error('[IPC] session id required');
    remoteAccess().revokeSession(id);
    return remoteAccess().status();
  });
  ipcMain.handle('remote:revokeAll', async (): Promise<RemoteAccessStatus> => {
    remoteAccess().revokeAllSessions();
    return remoteAccess().status();
  });
  ipcMain.handle('rules:preview', async (_event, url: string, source?: string) => {
    if (typeof url !== 'string' || !url.trim()) return {};
    return resolveRule(
      getRuleStore().list(),
      {
        url: url.trim(),
        filename: filenameFromUrl(url.trim()),
        source: (source as RuleSource) || 'manual',
      },
      { downloadDir: loadSettings().downloadDir },
    );
  });
  ipcMain.handle(
    'tasks:addUrl',
    async (
      _event,
      url: string,
      options?: AddTaskOptions,
    ) => {
      if (typeof url !== 'string') throw new Error('[IPC] url must be string');
      // Overwrite policy: remove existing same-URL tasks (and their files) before adding.
      if (options?.duplicateAction === 'overwrite') {
        const dup = runner.findDuplicates(url);
        for (const old of [...dup.active, ...dup.completed]) {
          await runner.remove(old.id, true).catch((error: unknown) => {
            logError('overwrite remove failed', old.id, error);
          });
        }
      }
      const task = await runner.addFromCapture(
        {
          kind: 'direct',
          url,
          title: options?.title,
          headers: options?.headers,
          saveDir: options?.saveDir,
          startPaused: options?.startPaused,
          expectedSha256: options?.expectedSha256,
          priority: options?.priority,
          scheduledAt: options?.scheduledAt,
          repeatRule: options?.repeatRule,
          repeatWeekday: options?.repeatWeekday,
          repeatTime: options?.repeatTime,
          repeatCatchUp: options?.repeatCatchUp,
          mediaSubtitles: options?.mediaSubtitles,
          mediaThumbnail: options?.mediaThumbnail,
          mediaAudioFormat: options?.mediaAudioFormat,
          source: 'manual',
          mirrors: options?.mirrors,
          btSelectFiles: options?.btSelectFiles,
          btSeedRatio: options?.btSeedRatio,
          btSeedTimeMin: options?.btSeedTimeMin,
          btUploadLimitBps: options?.btUploadLimitBps,
        },
        { skipDedupe: true },
      );
      if (options?.mediaQuality) runner.setTaskMediaQuality(task.id, options.mediaQuality);
      broadcastTasks();
      return runner.get(task.id) || task;
    },
  );
  ipcMain.handle('tasks:checkDuplicate', async (_event, url: string) => {
    if (typeof url !== 'string' || !url.trim()) return { active: [], completed: [] };
    return runner.findDuplicates(url);
  });
  ipcMain.handle('tasks:retryNow', async (_event, taskId: string) => {
    if (typeof taskId !== 'string' || !taskId) throw new Error('[IPC] taskId required');
    const task = await runner.retryNow(taskId);
    broadcastTasks();
    return task;
  });
  ipcMain.handle(
    'tasks:addTorrentFile',
    async (
      _event,
      fileName: string,
      data: Uint8Array,
      options?: { priority?: TaskPriority; startPaused?: boolean; scheduledAt?: string },
    ) => {
      if (typeof fileName !== 'string' || !/\.torrent$/i.test(fileName)) {
        throw new Error('[IPC] 仅支持 .torrent 文件');
      }
      const bytes = Buffer.from(data || []);
      if (bytes.length === 0) throw new Error('[IPC] .torrent 文件为空');
      if (bytes.length > 16 * 1024 * 1024) throw new Error('[IPC] .torrent 文件超过 16 MB 上限');
      // Bencoded dictionaries always start with 'd'.
      if (bytes[0] !== 0x64) throw new Error('[IPC] 不是有效的 .torrent 文件');
      const dir = path.join(userDataDir(), 'torrents');
      await fsp.mkdir(dir, { recursive: true });
      const safeName = path.basename(fileName).replace(/[^\w.\-\u4e00-\u9fff]+/g, '_').slice(-80);
      const stored = path.join(dir, `${randomUUID().slice(0, 8)}-${safeName}`);
      await fsp.writeFile(stored, bytes);
      const task = await runner.addFromCapture(
        {
          kind: 'torrent',
          url: stored,
          suggestedFilename: safeName,
          priority: options?.priority,
          startPaused: options?.startPaused,
          scheduledAt: options?.scheduledAt,
        },
        { skipDedupe: true },
      );
      broadcastTasks();
      return runner.get(task.id) || task;
    },
  );
  ipcMain.handle('dialog:chooseDirectory', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });
  ipcMain.handle('media:probeFormats', async (_event, url: string) => {
    if (typeof url !== 'string' || !url) throw new Error('[IPC] url required');
    return runner.probeMediaFormats(url);
  });
  ipcMain.handle('media:probePlaylist', async (_event, url: string): Promise<PlaylistProbeResult | null> => {
    if (typeof url !== 'string' || !url.trim()) throw new Error('[IPC] url required');
    const info = await runner.probePlaylist(url.trim());
    return {
      title: info.title,
      webpageUrl: info.webpageUrl,
      entries: info.entries,
      isPlaylist: info.entries.length > 0,
    };
  });
  ipcMain.handle('tasks:pause', async (_event, taskId: string) => {
    await runner.pause(taskId);
  });
  ipcMain.handle('tasks:resume', async (_event, taskId: string) => {
    await runner.resume(taskId);
    broadcastTasks();
  });
  ipcMain.handle('tasks:cancel', async (_event, taskId: string) => {
    await runner.cancel(taskId);
    broadcastTasks();
  });
  ipcMain.handle('tasks:setSpeedLimit', async (_event, taskId: string, limitBps: number) => {
    if (typeof taskId !== 'string' || !taskId) throw new Error('[IPC] taskId required');
    if (typeof limitBps !== 'number' || !Number.isFinite(limitBps) || limitBps < 0) {
      throw new Error('[IPC] limitBps must be a non-negative number');
    }
    const task = runner.setTaskSpeedLimit(taskId, limitBps);
    broadcastTasks();
    return task;
  });
  ipcMain.handle('tasks:setMediaQuality', async (_event, taskId: string, quality: MediaQuality) => {
    if (typeof taskId !== 'string' || !taskId) throw new Error('[IPC] taskId required');
    const allowed: MediaQuality[] = ['best', '2160', '1440', '1080', '720', '480', 'audio'];
    if (!allowed.includes(quality)) throw new Error('[IPC] invalid media quality');
    const task = runner.setTaskMediaQuality(taskId, quality);
    broadcastTasks();
    return task;
  });
  ipcMain.handle('tasks:setPriority', async (_event, taskId: string, priority: TaskPriority) => {
    if (typeof taskId !== 'string' || !taskId) throw new Error('[IPC] taskId required');
    if (priority !== 0 && priority !== 1 && priority !== 2) throw new Error('[IPC] invalid priority');
    const task = runner.setTaskPriority(taskId, normalizeTaskPriority(priority));
    broadcastTasks();
    return task;
  });
  ipcMain.handle('tasks:moveQueue', async (_event, taskId: string, direction: 'up' | 'down') => {
    if (typeof taskId !== 'string' || !taskId) throw new Error('[IPC] taskId required');
    if (direction !== 'up' && direction !== 'down') throw new Error('[IPC] invalid direction');
    const task = runner.moveTaskInQueue(taskId, direction);
    broadcastTasks();
    return task;
  });
  ipcMain.handle('tasks:reorderQueue', async (_event, taskId: string, targetTaskId: string) => {
    if (typeof taskId !== 'string' || !taskId) throw new Error('[IPC] taskId required');
    if (typeof targetTaskId !== 'string' || !targetTaskId) throw new Error('[IPC] targetTaskId required');
    const task = runner.reorderQueueTask(taskId, targetTaskId);
    broadcastTasks();
    return task;
  });
  ipcMain.handle('tasks:batchUpdate', async (_event, ids: string[], patch: BatchUpdatePatch) => {
    if (!Array.isArray(ids)) throw new Error('[IPC] ids required');
    const cleanPatch: BatchUpdatePatch = {};
    if (patch && typeof patch === 'object') {
      if (patch.priority !== undefined) cleanPatch.priority = normalizeTaskPriority(patch.priority);
      if (patch.category !== undefined) cleanPatch.category = patch.category;
      if (patch.saveDir !== undefined) cleanPatch.saveDir = String(patch.saveDir);
    }
    const result = runner.batchUpdate(ids, cleanPatch);
    broadcastTasks();
    return result;
  });
  ipcMain.handle('tools:list', async () => listTools(toolResolveOptions(loadSettings())));
  ipcMain.handle('tools:install', async (_event, kind: ToolKind) => {
    if (!isToolKind(kind)) throw new Error('[IPC] invalid tool kind');
    const destDir = path.join(userDataDir(), 'bin');
    const fetchImpl: FetchLike = (input, init) =>
      net.fetch(input, init as Parameters<typeof net.fetch>[1]);
    const installed = await installTool(kind, {
      destDir,
      fetchImpl,
      onProgress: (progress) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('tools:progress', progress);
        }
      },
    });
    const key = settingsKeyForTool(kind);
    const next = normalizeSettings({ [key]: installed.path } as Partial<AppSettings>);
    await applySettingsToRunner(runner, next);
    return listTools(toolResolveOptions(loadSettings()));
  });
  ipcMain.handle('tasks:remove', async (_event, taskId: string, deleteFiles: boolean) => {
    await runner.remove(taskId, Boolean(deleteFiles));
    broadcastTasks();
  });
  ipcMain.handle('tasks:pauseAll', async () => {
    const count = await runner.pauseAll();
    broadcastTasks();
    return count;
  });
  ipcMain.handle('tasks:resumeAll', async () => {
    const count = await runner.resumeAll();
    broadcastTasks();
    return count;
  });
  ipcMain.handle('tasks:clearFinished', async () => {
    const count = await runner.clearFinished();
    broadcastTasks();
    return count;
  });
  ipcMain.handle('tasks:clearFailed', async () => {
    const count = await runner.clearFailed();
    broadcastTasks();
    return count;
  });

  ipcMain.handle('settings:export', async () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const result = await dialog.showSaveDialog({
      title: tr('导出设置'),
      defaultPath: path.join(app.getPath('documents'), `LocalDM-settings-${stamp}.json`),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return null;
    const exported: Record<string, unknown> = { ...loadSettings() };
    // Never export credentials; they are machine/account bound.
    for (const key of SECRET_SETTING_KEYS) delete exported[key];
    exported._localdmExport = { version: app.getVersion(), exportedAt: new Date().toISOString() };
    await fsp.writeFile(result.filePath, JSON.stringify(exported, null, 2), 'utf8');
    return result.filePath;
  });

  ipcMain.handle('settings:import', async () => {
    const result = await dialog.showOpenDialog({
      title: tr('导入设置'),
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const raw = await fsp.readFile(result.filePaths[0], 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('[IPC] 配置文件格式不正确');
    }
    // Only accept known setting keys; secrets are never imported from a file.
    const partial: Partial<AppSettings> = {};
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[]) {
      if (key in parsed && !(SECRET_SETTING_KEYS as readonly string[]).includes(key)) {
        (partial as Record<string, unknown>)[key] = parsed[key];
      }
    }
    partial.onboardingDone = true;
    const next = normalizeSettings(partial);
    await applySettingsToRunner(runner, next);
    if (next.systemTakeoverEnabled && next.clipboardTakeoverEnabled) startClipboardTakeoverMonitor();
    else stopClipboardTakeoverMonitor();
    return next;
  });

  ipcMain.handle('settings:reset', async () => {
    const current = loadSettings();
    const next = normalizeSettings({
      ...DEFAULT_SETTINGS,
      downloadDir: current.downloadDir,
      onboardingDone: true,
    });
    await applySettingsToRunner(runner, next);
    stopClipboardTakeoverMonitor();
    return next;
  });

  ipcMain.handle('app:exportDiagnostics', async () => {
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
    const result = await dialog.showSaveDialog({
      title: tr('导出诊断包'),
      defaultPath: path.join(app.getPath('documents'), `LocalDM-diagnostics-${stamp}.zip`),
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    });
    if (result.canceled || !result.filePath) return null;
    const tmpDir = path.join(userDataDir(), 'tmp-diagnostics');
    await fsp.rm(tmpDir, { recursive: true, force: true });
    await fsp.mkdir(tmpDir, { recursive: true });
    const logDir = getLogDir();
    if (logDir && fs.existsSync(logDir)) {
      for (const entry of fs.readdirSync(logDir)) {
        const full = path.join(logDir, entry);
        if (entry === 'tasks' || !fs.statSync(full).isFile()) continue;
        await fsp.copyFile(full, path.join(tmpDir, entry)).catch(() => undefined);
      }
      const tasksDir = path.join(logDir, 'tasks');
      if (fs.existsSync(tasksDir)) {
        const taskLogs = fs
          .readdirSync(tasksDir)
          .map((name) => ({ name, full: path.join(tasksDir, name) }))
          .filter((x) => fs.statSync(x.full).isFile())
          .sort((a, b) => fs.statSync(b.full).mtimeMs - fs.statSync(a.full).mtimeMs)
          .slice(0, 40);
        await fsp.mkdir(path.join(tmpDir, 'tasks'), { recursive: true });
        for (const item of taskLogs) {
          await fsp.copyFile(item.full, path.join(tmpDir, 'tasks', item.name)).catch(() => undefined);
        }
      }
    }
    const redacted: Record<string, unknown> = { ...loadSettings() };
    for (const key of SECRET_SETTING_KEYS) {
      redacted[key] = redacted[key] ? '***' : '';
    }
    delete redacted.httpProxy;
    await fsp.writeFile(path.join(tmpDir, 'settings-redacted.json'), JSON.stringify(redacted, null, 2), 'utf8');
    const tools = await listTools(toolResolveOptions(loadSettings())).catch(() => []);
    await fsp.writeFile(path.join(tmpDir, 'tools.json'), JSON.stringify(tools, null, 2), 'utf8');
    const diagSettings = loadSettings();
    const envReport = await runEnvironmentDiagnostics({
      appRoot: app.getAppPath(),
      version: app.getVersion(),
      settings: diagSettings,
      listTools: () => listTools(toolResolveOptions(diagSettings)),
      apiPort: apiPortBound,
      apiRunning: Boolean(apiServer && apiPortBound > 0),
    }).catch(() => null);
    if (envReport) {
      await fsp.writeFile(
        path.join(tmpDir, 'diagnostics-report.json'),
        JSON.stringify(envReport, null, 2),
        'utf8',
      );
    }
    await fsp
      .writeFile(path.join(tmpDir, 'workflows.json'), JSON.stringify(workflowStore().list(), null, 2), 'utf8')
      .catch(() => undefined);
    await fsp
      .writeFile(
        path.join(tmpDir, 'workflow-runs.json'),
        JSON.stringify(workflowStore().listRuns(undefined, 75), null, 2),
        'utf8',
      )
      .catch(() => undefined);
    await fsp
      .writeFile(path.join(tmpDir, 'remote-status.json'), JSON.stringify(remoteAccess().status(), null, 2), 'utf8')
      .catch(() => undefined);
    await fsp
      .writeFile(
        path.join(tmpDir, 'plugin-audit.json'),
        JSON.stringify(getPluginManager().getAuditLog(100), null, 2),
        'utf8',
      )
      .catch(() => undefined);
    const tasksForDiagnostics = runner.list();
    const failedDiagnostics = tasksForDiagnostics
      .filter((task) => task.status === 'failed')
      .slice(0, 50)
      .map((task) => ({
        id: task.id,
        filename: task.filename,
        error: task.error,
        diagnosis: diagnoseTaskFailure(task, { proxyConfigured: Boolean(diagSettings.httpProxy) }),
      }));
    await fsp
      .writeFile(
        path.join(tmpDir, 'failed-tasks-diagnostics.json'),
        JSON.stringify(failedDiagnostics, null, 2),
        'utf8',
      )
      .catch(() => undefined);
    const tasks = runner.list();
    await fsp.writeFile(
      path.join(tmpDir, 'info.json'),
      JSON.stringify(
        {
          version: app.getVersion(),
          electron: process.versions.electron,
          node: process.versions.node,
          platform: process.platform,
          arch: process.arch,
          apiPort: apiPortBound,
          tasks: {
            total: tasks.length,
            byStatus: tasks.reduce<Record<string, number>>((acc, task) => {
              acc[task.status] = (acc[task.status] || 0) + 1;
              return acc;
            }, {}),
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    const psQuote = (value: string): string => `'${value.replace(/'/g, "''")}'`;
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `Compress-Archive -Path ${psQuote(path.join(tmpDir, '*'))} -DestinationPath ${psQuote(result.filePath)} -Force`,
          ],
          { windowsHide: true, stdio: 'ignore' },
        );
        child.on('error', reject);
        child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`Compress-Archive exit ${code}`))));
      });
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
    }
    return result.filePath;
  });

  ipcMain.handle('app:checkUpdate', async (_event, channel?: UpdateChannel) => {
    const settings = loadSettings();
    const selected: UpdateChannel =
      channel === 'prerelease' || channel === 'stable' ? channel : settings.updateChannel;
    const info = await fetchUpdateForChannel(selected);
    lastUpdateInfo = info;
    return info;
  });

  ipcMain.handle('app:downloadUpdate', async (_event, asset: { name?: string; url?: string }) => {
    if (!asset || typeof asset.url !== 'string' || typeof asset.name !== 'string') {
      throw new Error('[IPC] invalid update asset');
    }
    const known = lastUpdateInfo?.assets.find((a) => a.url === asset.url && a.name === asset.name);
    const target: UpdateAsset = known || { name: asset.name, url: asset.url, size: 0 };
    return performUpdateDownload(target, lastUpdateInfo);
  });

  ipcMain.handle('app:openUpdateFile', async (_event, filePath: string) => {
    if (typeof filePath !== 'string' || !filePath) throw new Error('[IPC] path required');
    const updatesDir = path.resolve(userDataDir(), 'updates');
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(updatesDir + path.sep)) throw new Error('[IPC] 不允许打开该路径');
    if (!fs.existsSync(resolved)) throw new Error('[IPC] 安装包不存在');
    await shell.openPath(resolved);
  });

  ipcMain.handle('app:installUpdate', async (_event, filePath: string) => {
    if (typeof filePath !== 'string' || !filePath) throw new Error('[IPC] path required');
    const updatesDir = path.resolve(userDataDir(), 'updates');
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(updatesDir + path.sep)) throw new Error('[IPC] 不允许安装该路径');
    if (!fs.existsSync(resolved)) throw new Error('[IPC] 安装包不存在');
    if (process.platform !== 'win32') {
      await shell.openPath(resolved);
      return;
    }
    if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE) {
      throw new Error('[IPC] 便携版或开发模式不支持自动静默安装，请手动运行安装包');
    }
    if (!/\.exe$/i.test(resolved)) throw new Error('[IPC] 仅支持 .exe 安装包');
    const currentExe = process.execPath;
    const inProgramFiles = /^[A-Za-z]:\\Program Files/i.test(path.dirname(currentExe));
    const nsFlags = inProgramFiles ? '/S /allusers' : '/S /currentuser';
    const scriptPath = path.join(updatesDir, `install-${Date.now()}.cmd`);
    const script = [
      '@echo off',
      `"${resolved}" ${nsFlags}`,
      `start "" "${currentExe}"`,
      '',
    ].join('\r\n');
    await fsp.writeFile(scriptPath, script, 'utf8');
    const child = spawn('cmd.exe', ['/d', '/c', scriptPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    log('update install launched', path.basename(resolved));
    setTimeout(() => {
      isQuitting = true;
      app.quit();
    }, 500);
  });

  ipcMain.handle('tasks:export', async (_event, ids?: string[]): Promise<string | null> => {
    const stamp = new Date().toISOString().slice(0, 10);
    const result = await dialog.showSaveDialog({
      title: tr('导出任务记录'),
      defaultPath: path.join(app.getPath('documents'), `LocalDM-tasks-${stamp}.json`),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return null;
    const tasks = runner.exportTasks(Array.isArray(ids) ? ids : undefined);
    const content = serializeTasks(tasks, loadSettings().downloadDir);
    await fsp.writeFile(result.filePath, content, 'utf8');
    return result.filePath;
  });

  ipcMain.handle('tasks:import', async (): Promise<TaskImportResult | null> => {
    const result = await dialog.showOpenDialog({
      title: tr('导入任务记录'),
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const raw = await fsp.readFile(result.filePaths[0], 'utf8');
    const parsed = parseTaskTransfer(raw);
    const imported = runner.importTasks({
      tasks: parsed.tasks,
      fromRoot: parsed.rootDir,
      toRoot: loadSettings().downloadDir,
    });
    broadcastTasks();
    return { ...imported, filePath: result.filePaths[0] };
  });

  ipcMain.handle('proxy:test', async (_event, proxyUrl: string): Promise<ProxyTestResult> => {
    const target = String(proxyUrl || '').trim();
    if (target && !/^(https?|socks5?|socks4):\/\//i.test(target)) {
      return { ok: false, error: '代理地址格式不正确' };
    }
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const testSession = session.fromPartition(`localdm-proxy-test-${Date.now()}`);
      await testSession.setProxy({
        proxyRules: target || 'direct://',
        proxyBypassRules: '<-loopback>',
      });
      const response = await testSession.fetch('https://api.ipify.org?format=json', {
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const text = await response.text();
      let ip = text.trim();
      try {
        const parsed = JSON.parse(text) as { ip?: string };
        if (parsed && typeof parsed.ip === 'string') ip = parsed.ip;
      } catch {
        /* plain text IP */
      }
      return { ok: true, latencyMs: Date.now() - started, ip };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, latencyMs: Date.now() - started, error: message };
    } finally {
      clearTimeout(timer);
    }
  });

  ipcMain.handle('traffic:get', async (): Promise<TrafficSnapshot> => {
    return trafficTracker ? trafficTracker.snapshot() : emptyTrafficSnapshot();
  });

  ipcMain.handle('subscriptions:list', async () => subscriptionManager?.list() || []);
  ipcMain.handle(
    'subscriptions:save',
    async (_event, feed: Parameters<SubscriptionManager['save']>[0]) => {
      if (!subscriptionManager) throw new Error('[IPC] subscription manager not ready');
      if (!feed || typeof feed !== 'object') throw new Error('[IPC] invalid feed');
      return subscriptionManager.save(feed);
    },
  );
  ipcMain.handle('subscriptions:remove', async (_event, id: string) => {
    if (!subscriptionManager) return [];
    return subscriptionManager.remove(String(id || ''));
  });
  ipcMain.handle('subscriptions:check', async (_event, id?: string) => {
    if (!subscriptionManager) return [];
    return subscriptionManager.check(typeof id === 'string' && id ? id : undefined);
  });

  ipcMain.handle('dedupe:scan', async () => runner.getHashIndex().duplicateGroups());
  ipcMain.handle('dedupe:trash', async (_event, paths: string[]): Promise<number> => {
    if (!Array.isArray(paths)) throw new Error('[IPC] paths must be an array');
    const index = runner.getHashIndex();
    let trashed = 0;
    const removed: string[] = [];
    for (const raw of paths) {
      if (typeof raw !== 'string' || !raw.trim()) continue;
      const target = path.resolve(raw);
      if (!index.ownsPath(target)) continue;
      if (!fs.existsSync(target)) {
        removed.push(target);
        continue;
      }
      try {
        await shell.trashItem(target);
        trashed += 1;
        removed.push(target);
      } catch (error) {
        logError('trash duplicate failed', target, error);
      }
    }
    if (removed.length) index.removePaths(removed);
    return trashed;
  });

  ipcMain.handle('api:resetToken', async (): Promise<string> => {
    const token = randomUUID().replace(/-/g, '');
    fs.writeFileSync(tokenPath(), token, { encoding: 'utf8', mode: 0o600 });
    apiToken = token;
    log('API token rotated');
    return token;
  });
  ipcMain.handle('api:getAudit', async (): Promise<ApiAuditEntry[]> => [...apiAudit].reverse());
}

function startClipboardTakeoverMonitor(): void {
  if (clipboardTimer) return;
  // Seed with whatever is already on the clipboard: enabling the monitor or launching
  // the app must not auto-download a stale link copied earlier.
  try {
    const seed = clipboard.readText() as unknown;
    if (typeof seed === 'string') {
      const seeded = classifyClipboardDownloadText(seed);
      if (seeded) lastClipboardDownload = seeded.url;
    }
  } catch {
    /* clipboard unavailable — first tick will simply treat current text as new */
  }
  clipboardTimer = setInterval(() => {
    void (async () => {
      const settings = loadSettings();
      if (!settings.systemTakeoverEnabled || !settings.clipboardTakeoverEnabled) return;
      let text = '';
      try {
        const value = clipboard.readText() as string | Promise<string>;
        text = (await Promise.resolve(value)) || '';
      } catch {
        return;
      }
      const classified = classifyClipboardDownloadText(text);
      if (!classified) return;
      if (classified.url === lastClipboardDownload) return;
      lastClipboardDownload = classified.url;
      if (!taskRunner) return;
      try {
        const task = await taskRunner.addFromCapture({
          kind: classified.kind,
          url: classified.url,
          source: 'clipboard',
        });
        broadcastTasks();
        log('clipboard takeover', task.id, classified.url.slice(0, 80));
      } catch (error: unknown) {
        logError('clipboard takeover failed', error);
      }
    })();
  }, 1200);
}

function stopClipboardTakeoverMonitor(): void {
  if (!clipboardTimer) return;
  clearInterval(clipboardTimer);
  clipboardTimer = null;
}

function handleLocaldmProtocol(rawUrl: string): void {
  if (!rawUrl || !rawUrl.toLowerCase().startsWith(`${PROTOCOL_SCHEME}://`)) return;
  void (async () => {
    try {
      const decoded = decodeProtocolCapture(rawUrl);
      const payload = parseCaptureBody(JSON.stringify(decoded));
      if (!taskRunner) return;
      const task = await taskRunner.addFromCapture({ ...payload, source: 'protocol' } as CapturePayload);
      broadcastTasks();
      try {
        if (Notification.isSupported()) {
          const n = new Notification({
            title: `${APP_NAME} 已接管下载`,
            body: task.filename || payload.url.slice(0, 80),
          });
          n.show();
        }
      } catch {
        /* ignore */
      }
      showMainWindow();
      log('protocol capture', task.id, payload.url.slice(0, 80));
    } catch (error) {
      logError(
        'protocol capture failed',
        error instanceof Error ? error.message : String(error),
        rawUrl.slice(0, 120),
      );
    }
  })();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (!handleLaunchFlags(argv)) showMainWindow();
    const protocolArg = argv.find((item) => String(item).startsWith(`${PROTOCOL_SCHEME}://`));
    if (protocolArg) handleLocaldmProtocol(String(protocolArg));
  });

  app.on('open-url', (_event, url) => {
    handleLocaldmProtocol(url);
  });

  void app.whenReady().then(async () => {
    initLogger(userDataDir());
    if (process.defaultApp) {
      if (process.argv.length >= 2) {
        app.setAsDefaultProtocolClient(PROTOCOL_SCHEME, process.execPath, [
          path.resolve(process.argv[1]),
        ]);
      }
    } else {
      app.setAsDefaultProtocolClient(PROTOCOL_SCHEME);
    }

    const settings = loadSettings();
    // Tools pulled via the in-app installer live in userData/bin. If the matching settings
    // field was cleared, adopt the managed binary so engines still find it after restart.
    for (const kind of TOOL_KINDS) {
      const key = settingsKeyForTool(kind);
      if (!String(settings[key] || '').trim()) {
        const resolved = resolveToolPath(kind, toolResolveOptions(settings));
        if (resolved.source === 'managed') {
          settings[key] = resolved.path;
        }
      }
    }
    apiToken = ensureApiToken();
    fs.mkdirSync(settings.downloadDir, { recursive: true });
    await applyProxySettings(effectiveHttpProxy(settings), settings.proxyBypassDomains);
    applyAutoLaunch(settings.autoLaunch);
    buildAppMenu();
    createTray();
    if (process.argv.includes('--hidden') && settings.minimizeToTray) {
      log('started hidden to tray');
    }
    if (settings.systemTakeoverEnabled && settings.clipboardTakeoverEnabled) {
      startClipboardTakeoverMonitor();
    }

    taskRunner = new TaskRunner({
      userDataDir: userDataDir(),
      downloadDir: settings.downloadDir,
      maxConnections: settings.maxConnections,
      maxConnectionsPerServer: settings.maxConnectionsPerServer,
      minSegmentBytes: settings.minSegmentBytes,
      maxConcurrentTasks: settings.maxConcurrentTasks,
      globalSpeedLimitBps: effectiveScheduledLimit(settings),
      appRoot: app.getAppPath(),
      ytdlpPath: settings.ytdlpPath,
      ffmpegPath: settings.ffmpegPath,
      defaultMediaQuality: settings.defaultMediaQuality,
      mediaSubtitles: settings.mediaSubtitles,
      mediaThumbnail: settings.mediaThumbnail,
      mediaAudioFormat: settings.mediaAudioFormat,
      httpProxy: settings.httpProxy,
      proxyBypassDomains: settings.proxyBypassDomains,
      maxRetryCount: settings.maxRetryCount,
      retryDelayMs: settings.retryDelayMs,
      hfCookie: settings.hfCookie,
      hfToken: settings.hfToken,
      siteHeaders: settings.siteHeaders,
      hfConnectionCap: 4,
      aria2cPath: settings.aria2cPath,
      enableBt: settings.enableBt,
      adaptiveDegrade: settings.adaptiveDegrade,
      cookieBrowser: settings.cookieBrowser,
      cookieFile: settings.cookieFile,
      askVideoQuality: settings.askVideoQuality,
      useNativeHls: settings.useNativeHls,
      downloadMode: settings.downloadMode,
      btTrackers: effectiveBtTrackers(settings),
      btMetadataTimeoutSec: settings.btMetadataTimeoutSec,
      btSeedRatio: settings.btSeedRatio,
      btSeedTimeMin: settings.btSeedTimeMin,
      btUploadLimitBps: settings.btUploadLimitBps,
      btSelectFiles: settings.btSelectFiles,
      rules: getRuleStore().list(),
      archiveOnComplete: settings.archiveOnComplete,
      archiveDir: settings.archiveDir,
      postExtractArchive: settings.postExtractArchive,
      postExtractDir: settings.postExtractDir,
      postTranscodeEnabled: settings.postTranscodeEnabled,
      postTranscodeTarget: settings.postTranscodeTarget,
      postTranscodeHardware: settings.postTranscodeHardware,
      onRuleMatched: recordRuleHit,
      onTaskStatusSettled: handleTaskSettled,
      onTaskCreated: handleTaskCreated,
    });
    taskRunner.on('tasks', () => {
      if (taskRunner && taskRunner.list().some((task) => isActiveTaskStatus(task.status))) {
        afterAllFired = false;
      }
      broadcastTasks();
    });
    refreshScheduleTimer();
    updateSystemProgress(taskRunner.list());
    applyGlobalShortcuts(settings);
    refreshJumpList();
    refreshUpdateAutoTimer();
    startTrafficSampler();
    startSubscriptionPolling();
    startWebhookOutboxTimer();
    refreshTrackerTimer();
    refreshCleanupTimer();
    if (settings.workflowsEnabled) workflowEngine().start();
    if (settings.remoteAccessEnabled) {
      void syncRemoteAccess(settings).catch((error: unknown) =>
        logError('remote access start failed', error instanceof Error ? error.message : String(error)),
      );
    }
    if (settings.btTrackerSubscribeUrl) {
      void refreshTrackerSubscription(false).catch((error: unknown) =>
        logError('tracker subscription refresh failed', error instanceof Error ? error.message : String(error)),
      );
    }

    const makeApiServer = (port: number): LocalApiServer =>
      new LocalApiServer({
        port,
        token: apiToken,
        getToken: () => apiToken,
        requireToken: settings.requireApiToken,
        getRequireToken: () => Boolean(loadSettings().requireApiToken),
        getReadOnly: () => Boolean(loadSettings().apiReadOnly),
        onAudit: pushApiAudit,
        getSystemTakeoverEnabled: () => Boolean(loadSettings().systemTakeoverEnabled),
        onCapture: async (payload) => {
          const task = await taskRunner!.addFromCapture({ ...payload, source: 'browser' });
          broadcastTasks();
          try {
            notifyTaskEvent('captured', task.filename || task.url.slice(0, 80));
          } catch {
            /* ignore */
          }
          return task;
        },
        tasks: {
          list: () => taskRunner!.list(),
          get: (id) => taskRunner!.get(id),
          create: async (input) => {
            const task = await taskRunner!.createTask(input);
            broadcastTasks();
            return task;
          },
          pause: async (id) => {
            await taskRunner!.pause(id);
            broadcastTasks();
          },
          resume: async (id) => {
            await taskRunner!.resume(id);
            broadcastTasks();
          },
          retry: async (id) => {
            const task = await taskRunner!.retryNow(id);
            broadcastTasks();
            return task;
          },
          remove: async (id, deleteFiles) => {
            await taskRunner!.remove(id, deleteFiles);
            broadcastTasks();
          },
          move: (id, direction) => {
            const task = taskRunner!.moveTaskInQueue(id, direction);
            broadcastTasks();
            return task;
          },
          reorder: (id, targetTaskId) => {
            const task = taskRunner!.reorderQueueTask(id, targetTaskId);
            broadcastTasks();
            return task;
          },
          batch: (ids, patch) => {
            const result = taskRunner!.batchUpdate(ids, patch as BatchUpdatePatch);
            broadcastTasks();
            return result;
          },
          repair: async (id, action) => {
            const task = await taskRunner!.repairTask(id, action);
            broadcastTasks();
            return task;
          },
          retryPostProcess: async (id) => {
            const task = await taskRunner!.retryPostProcess(id);
            broadcastTasks();
            return task;
          },
          cancelPostProcess: (id) => {
            const ok = taskRunner!.cancelPostProcess(id);
            if (ok) broadcastTasks();
            return ok;
          },
        },
        stats: () => {
          const tasks = taskRunner!.list();
          const byStatus: Record<string, number> = {};
          const byCategory: Record<string, number> = {};
          let totalSpeedBps = 0;
          for (const task of tasks) {
            byStatus[task.status] = (byStatus[task.status] || 0) + 1;
            byCategory[task.category] = (byCategory[task.category] || 0) + 1;
            if (task.status === 'downloading' || task.status === 'merging') totalSpeedBps += task.speedBps || 0;
          }
          const settingsNow = loadSettings();
          return {
            total: tasks.length,
            byStatus,
            byCategory,
            totalSpeedBps,
            globalSpeedLimitBps: effectiveScheduledLimit(settingsNow),
            scheduledWindowActive:
              effectiveScheduledLimit(settingsNow) !== Math.max(0, settingsNow.globalSpeedLimitBps),
            downloadMode: settingsNow.downloadMode,
            uptimeSeconds: Math.floor(process.uptime()),
          };
        },
        tools: () => listTools(toolResolveOptions(loadSettings())),
        version: () => app.getVersion(),
        rules: {
          list: () => getRuleStore().list(),
          save: (rule) => {
            const result = getRuleStore().upsert(rule as DownloadRule);
            taskRunner!.updateDeps({ rules: result.rules });
            return result;
          },
          remove: (id) => {
            const ok = getRuleStore().remove(id);
            taskRunner!.updateDeps({ rules: getRuleStore().list() });
            return ok;
          },
          saveAll: (rules) => {
            const next = getRuleStore().saveAll(rules);
            taskRunner!.updateDeps({ rules: next });
            return next;
          },
          preview: (url, source) =>
            resolveRule(
              getRuleStore().list(),
              {
                url,
                filename: filenameFromUrl(url),
                source: (source as RuleSource) || 'manual',
              },
              { downloadDir: loadSettings().downloadDir },
            ),
          reorder: (ids) => {
            const next = getRuleStore().reorder(ids);
            taskRunner!.updateDeps({ rules: next });
            return next;
          },
          listHits: () => getRuleHitStore().list(),
        },
        plugins: {
          list: () => getPluginManager().list(),
          reload: () => getPluginManager().reload(),
          setEnabled: (id, enabled) => getPluginManager().setEnabled(id, enabled),
        },
        webhooks: {
          list: () => getWebhookOutbox().list(),
          replay: (id) => {
            const record = getWebhookOutbox().replay(id);
            if (record) kickWebhookOutbox();
            return record;
          },
          remove: (id) => getWebhookOutbox().remove(id),
        },
        cleanup: () => runExpiredCleanup(true),
        diagnostics: () => {
          const settingsNow = loadSettings();
          return runEnvironmentDiagnostics({
            appRoot: app.getAppPath(),
            version: app.getVersion(),
            settings: settingsNow,
            listTools: () => listTools(toolResolveOptions(settingsNow)),
            apiPort: apiPortBound,
            apiRunning: Boolean(apiServer && apiPortBound > 0),
          });
        },
        workflows: {
          list: () => workflowStore().list(),
          save: (workflow) => {
            const saved = workflowStore().upsert(workflow);
            if (loadSettings().workflowsEnabled) workflowEngine().start();
            return saved;
          },
          remove: (id) => workflowStore().remove(id),
          setEnabled: (id, enabled) => {
            const saved = workflowStore().setEnabled(id, Boolean(enabled));
            if (loadSettings().workflowsEnabled) workflowEngine().start();
            return saved;
          },
          testRun: (id) => workflowEngine().testRun(id),
          listRuns: (workflowId) => workflowStore().listRuns(workflowId, 100),
          importJson: (text) => {
            const imported = workflowStore().importJson(text, { replace: false });
            if (loadSettings().workflowsEnabled) workflowEngine().start();
            return imported;
          },
        },
        testWebhook: async () => {
          const settingsNow = loadSettings();
          const url = String(settingsNow.webhookUrl || '').trim();
          if (!isValidWebhookUrl(url)) throw new Error('未配置有效的 Webhook URL（需 http/https）');
          const now = new Date().toISOString();
          const demoTask: DownloadTask = {
            id: 'webhook-test',
            url: 'https://example.com/localdm-webhook-test',
            filename: 'localdm-webhook-test',
            savePath: '',
            category: 'other' as DownloadTask['category'],
            status: 'completed',
            totalBytes: 0,
            doneBytes: 0,
            speedBps: 0,
            etaSeconds: null,
            canResume: false,
            mediaKind: 'unknown' as DownloadTask['mediaKind'],
            segments: [],
            headers: {},
            createdAt: now,
            updatedAt: now,
          };
          return deliverWebhook({
            url,
            secret: settingsNow.webhookSecret || undefined,
            event: 'completed',
            task: demoTask,
          });
        },
        settings: {
          get: () => loadSettings(),
          update: async (partial) => {
            const next = normalizeSettings(partial as Partial<AppSettings>);
            await applySettingsToRunner(taskRunner!, next);
            if (next.systemTakeoverEnabled && next.clipboardTakeoverEnabled) {
              startClipboardTakeoverMonitor();
            } else {
              stopClipboardTakeoverMonitor();
            }
            return next;
          },
        },
      });

    const preferredPort = settings.apiPort || API_DEFAULT_PORT;
    let bound: number | null = null;
    for (let offset = 0; offset <= 10 && bound === null; offset += 1) {
      const candidate = preferredPort + offset;
      apiServer = makeApiServer(candidate);
      try {
        bound = await apiServer.start();
        apiPortBound = bound;
        log('API listening', `127.0.0.1:${bound}`);
      } catch (error) {
        logError('API bind failed', candidate, error);
        try {
          await apiServer.stop();
        } catch {
          /* ignore */
        }
        apiServer = null;
      }
    }
    if (bound === null) {
      logError('API failed to bind any port near', preferredPort);
    }

    registerIpc(taskRunner);
    createWindow();
    handleLaunchFlags(process.argv);

    const coldProtocol = process.argv.find((item) =>
      String(item).startsWith(`${PROTOCOL_SCHEME}://`),
    );
    if (coldProtocol) handleLocaldmProtocol(String(coldProtocol));

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
      else showMainWindow();
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    stopClipboardTakeoverMonitor();
    if (trafficTimer) clearInterval(trafficTimer);
    if (feedTimer) clearInterval(feedTimer);
    if (feedKickTimer) clearTimeout(feedKickTimer);
    if (updateTimer) clearInterval(updateTimer);
    if (updateKickTimer) clearTimeout(updateKickTimer);
    if (scheduleTimer) clearTimeout(scheduleTimer);
    if (trackerTimer) clearInterval(trackerTimer);
    if (webhookTimer) clearInterval(webhookTimer);
    if (cleanupTimer) clearInterval(cleanupTimer);
    try {
      globalShortcut.unregisterAll();
    } catch {
      /* ignore */
    }
    try {
      trafficTracker?.flush(true);
    } catch {
      /* ignore */
    }
    void apiServer?.stop();
    try {
      workflowEngineInstance?.stop();
    } catch {
      /* ignore */
    }
    try {
      void remoteAccessInstance?.stop();
    } catch {
      /* ignore */
    }
    try {
      closeTaskDatabase();
    } catch {
      /* ignore */
    }
    void import('./engine/torrentEngine')
      .then((m) => m.getAria2Daemon().shutdown())
      .catch(() => undefined);
  });

  app.on('window-all-closed', () => {
    if (process.platform === 'darwin') return;
    if (currentSettings().minimizeToTray && tray) return;
    app.quit();
  });
}
