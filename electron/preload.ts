import { contextBridge, ipcRenderer } from 'electron';
import type { AppSettings, DownloadTask, MediaQuality, TaskPriority, UpdateChannel } from '../shared/types';
import type { ToolInfo, ToolKind, ToolProgress } from '../shared/tools';
import type {
  AddTaskOptions,
  ApiAuditEntry,
  BatchUpdatePatch,
  BatchUpdateResult,
  BootstrapPayload,
  CleanupResult,
  DuplicateCheckResult,
  DuplicateGroup,
  FeedCheckResult,
  LocalDmBridge,
  MenuAction,
  PlaylistProbeResult,
  PluginInfo,
  PluginAuditEntry,
  ProxyTestResult,
  SubscriptionFeed,
  TaskImportResult,
  TaskRepairAction,
  TrafficSnapshot,
  UpdateDownloadResult,
  UpdateInfo,
  UpdateProgress,
  WebhookDeliveryInfo,
} from '../shared/ipc';
import type { DownloadRule, RuleHit, RuleResolution, RuleSource } from '../shared/rules';
import type { DiagnosticsReport } from '../shared/diagnostics';
import type { Workflow, WorkflowRun } from '../shared/workflows';
import type { RemoteAccessStatus, RemotePairingPayload, RemoteScope } from '../shared/remote';

const api: LocalDmBridge = {
  getBootstrap: () => ipcRenderer.invoke('app:getBootstrap') as Promise<BootstrapPayload>,
  saveSettings: (partial: Partial<AppSettings>) =>
    ipcRenderer.invoke('app:saveSettings', partial) as Promise<AppSettings>,
  exportSettings: () => ipcRenderer.invoke('settings:export') as Promise<string | null>,
  importSettings: () => ipcRenderer.invoke('settings:import') as Promise<AppSettings | null>,
  resetSettings: () => ipcRenderer.invoke('settings:reset') as Promise<AppSettings>,
  exportDiagnostics: () => ipcRenderer.invoke('app:exportDiagnostics') as Promise<string | null>,
  getTheme: () => ipcRenderer.invoke('app:getTheme') as Promise<AppSettings['theme']>,
  getExtensionStatus: () =>
    ipcRenderer.invoke('app:getExtensionStatus') as Promise<{
      extensionDir: string | null;
      manifestExists: boolean;
    }>,
  copyText: (text: string) => ipcRenderer.invoke('app:copyText', text) as Promise<boolean>,
  listTasks: () => ipcRenderer.invoke('tasks:list') as Promise<DownloadTask[]>,
  addTaskUrl: (url: string, options?: AddTaskOptions) =>
    ipcRenderer.invoke('tasks:addUrl', url, options) as Promise<DownloadTask>,
  addTorrentFile: (
    fileName: string,
    data: Uint8Array,
    options?: { priority?: TaskPriority; startPaused?: boolean; scheduledAt?: string },
  ) =>
    ipcRenderer.invoke('tasks:addTorrentFile', fileName, data, options) as Promise<DownloadTask>,
  checkDuplicate: (url: string) =>
    ipcRenderer.invoke('tasks:checkDuplicate', url) as Promise<DuplicateCheckResult>,
  retryTask: (taskId: string) =>
    ipcRenderer.invoke('tasks:retryNow', taskId) as Promise<DownloadTask>,
  chooseDirectory: () =>
    ipcRenderer.invoke('dialog:chooseDirectory') as Promise<string | null>,
  probeMediaFormats: (url: string) =>
    ipcRenderer.invoke('media:probeFormats', url) as Promise<import('../shared/types').MediaFormatList | null>,
  probePlaylist: (url: string) =>
    ipcRenderer.invoke('media:probePlaylist', url) as Promise<PlaylistProbeResult | null>,
  pauseTask: (taskId: string) => ipcRenderer.invoke('tasks:pause', taskId) as Promise<void>,
  resumeTask: (taskId: string) => ipcRenderer.invoke('tasks:resume', taskId) as Promise<void>,
  cancelTask: (taskId: string) => ipcRenderer.invoke('tasks:cancel', taskId) as Promise<void>,
  setTaskSpeedLimit: (taskId: string, limitBps: number) =>
    ipcRenderer.invoke('tasks:setSpeedLimit', taskId, limitBps) as Promise<DownloadTask>,
  setTaskMediaQuality: (taskId: string, quality: MediaQuality) =>
    ipcRenderer.invoke('tasks:setMediaQuality', taskId, quality) as Promise<DownloadTask>,
  setTaskPriority: (taskId: string, priority: TaskPriority) =>
    ipcRenderer.invoke('tasks:setPriority', taskId, priority) as Promise<DownloadTask>,
  moveTaskInQueue: (taskId: string, direction: 'up' | 'down') =>
    ipcRenderer.invoke('tasks:moveQueue', taskId, direction) as Promise<DownloadTask>,
  reorderQueueTask: (taskId: string, targetTaskId: string) =>
    ipcRenderer.invoke('tasks:reorderQueue', taskId, targetTaskId) as Promise<DownloadTask>,
  batchUpdateTasks: (ids: string[], patch: BatchUpdatePatch) =>
    ipcRenderer.invoke('tasks:batchUpdate', ids, patch) as Promise<BatchUpdateResult>,
  removeTask: (taskId: string, deleteFiles: boolean) =>
    ipcRenderer.invoke('tasks:remove', taskId, deleteFiles) as Promise<void>,
  checkTools: () => ipcRenderer.invoke('tools:list') as Promise<ToolInfo[]>,
  installTool: (kind: ToolKind) => ipcRenderer.invoke('tools:install', kind) as Promise<ToolInfo[]>,
  onToolsProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: ToolProgress) => listener(progress);
    ipcRenderer.on('tools:progress', handler);
    return () => {
      ipcRenderer.removeListener('tools:progress', handler);
    };
  },
  checkUpdate: (channel?: UpdateChannel) =>
    ipcRenderer.invoke('app:checkUpdate', channel) as Promise<UpdateInfo>,
  downloadUpdate: (asset) =>
    ipcRenderer.invoke('app:downloadUpdate', asset) as Promise<UpdateDownloadResult>,
  openUpdateFile: (filePath: string) =>
    ipcRenderer.invoke('app:openUpdateFile', filePath) as Promise<void>,
  installDownloadedUpdate: (filePath: string) =>
    ipcRenderer.invoke('app:installUpdate', filePath) as Promise<void>,
  onUpdateProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: UpdateProgress) => listener(progress);
    ipcRenderer.on('update:progress', handler);
    return () => {
      ipcRenderer.removeListener('update:progress', handler);
    };
  },
  onUpdateAvailable: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, info: UpdateInfo) => listener(info);
    ipcRenderer.on('update:available', handler);
    return () => {
      ipcRenderer.removeListener('update:available', handler);
    };
  },
  exportTasks: (ids?: string[]) =>
    ipcRenderer.invoke('tasks:export', ids) as Promise<string | null>,
  importTasks: () => ipcRenderer.invoke('tasks:import') as Promise<TaskImportResult | null>,
  testProxy: (proxyUrl: string) =>
    ipcRenderer.invoke('proxy:test', proxyUrl) as Promise<ProxyTestResult>,
  getTraffic: () => ipcRenderer.invoke('traffic:get') as Promise<TrafficSnapshot>,
  onTrafficUpdated: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: TrafficSnapshot) =>
      listener(snapshot);
    ipcRenderer.on('traffic:updated', handler);
    return () => {
      ipcRenderer.removeListener('traffic:updated', handler);
    };
  },
  listSubscriptions: () =>
    ipcRenderer.invoke('subscriptions:list') as Promise<SubscriptionFeed[]>,
  saveSubscription: (feed) =>
    ipcRenderer.invoke('subscriptions:save', feed) as Promise<SubscriptionFeed[]>,
  removeSubscription: (id: string) =>
    ipcRenderer.invoke('subscriptions:remove', id) as Promise<SubscriptionFeed[]>,
  checkSubscriptions: (id?: string) =>
    ipcRenderer.invoke('subscriptions:check', id) as Promise<FeedCheckResult[]>,
  onSubscriptionsUpdated: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, feeds: SubscriptionFeed[]) =>
      listener(feeds);
    ipcRenderer.on('subscriptions:updated', handler);
    return () => {
      ipcRenderer.removeListener('subscriptions:updated', handler);
    };
  },
  scanDuplicates: () => ipcRenderer.invoke('dedupe:scan') as Promise<DuplicateGroup[]>,
  trashDuplicateFiles: (paths: string[]) =>
    ipcRenderer.invoke('dedupe:trash', paths) as Promise<number>,
  resetApiToken: () => ipcRenderer.invoke('api:resetToken') as Promise<string>,
  getApiAudit: () => ipcRenderer.invoke('api:getAudit') as Promise<ApiAuditEntry[]>,
  listRules: () => ipcRenderer.invoke('rules:list') as Promise<DownloadRule[]>,
  saveRule: (rule: DownloadRule) =>
    ipcRenderer.invoke('rules:save', rule) as Promise<{ rule: DownloadRule; rules: DownloadRule[] }>,
  removeRule: (id: string) => ipcRenderer.invoke('rules:remove', id) as Promise<boolean>,
  saveAllRules: (rules: DownloadRule[]) =>
    ipcRenderer.invoke('rules:saveAll', rules) as Promise<DownloadRule[]>,
  reorderRules: (ids: string[]) =>
    ipcRenderer.invoke('rules:reorder', ids) as Promise<DownloadRule[]>,
  listRuleHits: () => ipcRenderer.invoke('rules:listHits') as Promise<RuleHit[]>,
  previewRule: (url: string, source?: RuleSource) =>
    ipcRenderer.invoke('rules:preview', url, source) as Promise<RuleResolution>,
  listPlugins: () => ipcRenderer.invoke('plugins:list') as Promise<PluginInfo[]>,
  reloadPlugins: () => ipcRenderer.invoke('plugins:reload') as Promise<PluginInfo[]>,
  setPluginEnabled: (id: string, enabled: boolean) =>
    ipcRenderer.invoke('plugins:setEnabled', id, enabled) as Promise<PluginInfo[]>,
  openPluginsDir: () => ipcRenderer.invoke('plugins:openDir') as Promise<void>,
  listPluginAudit: (limit?: number) =>
    ipcRenderer.invoke('plugins:audit', limit) as Promise<PluginAuditEntry[]>,
  runDiagnostics: () => ipcRenderer.invoke('diagnostics:run') as Promise<DiagnosticsReport>,
  repairTask: (taskId: string, action: TaskRepairAction) =>
    ipcRenderer.invoke('tasks:repair', taskId, action) as Promise<DownloadTask>,
  cancelPostProcess: (taskId: string) =>
    ipcRenderer.invoke('tasks:cancelPostProcess', taskId) as Promise<boolean>,
  retryPostProcess: (taskId: string) =>
    ipcRenderer.invoke('tasks:retryPostProcess', taskId) as Promise<DownloadTask>,
  listWorkflows: () => ipcRenderer.invoke('workflows:list') as Promise<Workflow[]>,
  saveWorkflow: (workflow: Partial<Workflow> & Record<string, unknown>) =>
    ipcRenderer.invoke('workflows:save', workflow) as Promise<{ workflow: Workflow; workflows: Workflow[] }>,
  removeWorkflow: (id: string) => ipcRenderer.invoke('workflows:remove', id) as Promise<boolean>,
  setWorkflowEnabled: (id: string, enabled: boolean) =>
    ipcRenderer.invoke('workflows:setEnabled', id, enabled) as Promise<Workflow[]>,
  importWorkflows: () =>
    ipcRenderer.invoke('workflows:import') as Promise<{ imported: number; workflows: Workflow[] } | null>,
  exportWorkflows: (ids?: string[]) =>
    ipcRenderer.invoke('workflows:export', ids) as Promise<string | null>,
  testWorkflow: (id: string) => ipcRenderer.invoke('workflows:testRun', id) as Promise<WorkflowRun>,
  listWorkflowRuns: (workflowId?: string) =>
    ipcRenderer.invoke('workflows:runs', workflowId) as Promise<WorkflowRun[]>,
  getRemoteStatus: () => ipcRenderer.invoke('remote:status') as Promise<RemoteAccessStatus>,
  setRemoteAccessEnabled: (enabled: boolean) =>
    ipcRenderer.invoke('remote:setEnabled', enabled) as Promise<RemoteAccessStatus>,
  createRemotePairing: (options?: { scope?: RemoteScope; ttlMinutes?: number; sessionMinutes?: number }) =>
    ipcRenderer.invoke('remote:createPairing', options) as Promise<RemotePairingPayload>,
  revokeRemoteSession: (id: string) =>
    ipcRenderer.invoke('remote:revokeSession', id) as Promise<RemoteAccessStatus>,
  revokeAllRemoteSessions: () => ipcRenderer.invoke('remote:revokeAll') as Promise<RemoteAccessStatus>,
  listWebhookDeliveries: () =>
    ipcRenderer.invoke('webhooks:list') as Promise<WebhookDeliveryInfo[]>,
  replayWebhookDelivery: (id: string) =>
    ipcRenderer.invoke('webhooks:replay', id) as Promise<WebhookDeliveryInfo | null>,
  removeWebhookDelivery: (id: string) =>
    ipcRenderer.invoke('webhooks:remove', id) as Promise<boolean>,
  runCleanup: () => ipcRenderer.invoke('maintenance:cleanup') as Promise<CleanupResult>,
  updateTrackerSubscription: () =>
    ipcRenderer.invoke('bt:updateTrackers') as Promise<{
      url: string;
      updatedAt: string;
      count: number;
      updated: boolean;
    }>,
  pauseAllTasks: () => ipcRenderer.invoke('tasks:pauseAll') as Promise<number>,
  resumeAllTasks: () => ipcRenderer.invoke('tasks:resumeAll') as Promise<number>,
  clearFinishedTasks: () => ipcRenderer.invoke('tasks:clearFinished') as Promise<number>,
  clearFailedTasks: () => ipcRenderer.invoke('tasks:clearFailed') as Promise<number>,
  showItemInFolder: (targetPath: string) =>
    ipcRenderer.invoke('shell:showItemInFolder', targetPath) as Promise<void>,
  openPath: (targetPath: string) => ipcRenderer.invoke('shell:openPath', targetPath) as Promise<void>,
  onTasksUpdated: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, tasks: DownloadTask[]) => listener(tasks);
    ipcRenderer.on('tasks:updated', handler);
    return () => {
      ipcRenderer.removeListener('tasks:updated', handler);
    };
  },
  onMenuAction: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, action: MenuAction) => listener(action);
    ipcRenderer.on('menu:action', handler);
    return () => {
      ipcRenderer.removeListener('menu:action', handler);
    };
  },
};

contextBridge.exposeInMainWorld('localdm', api);