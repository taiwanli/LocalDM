/**
 * Dev-only visual harness for the liquid-glass redesign.
 * Run: npm run dev:ui -- --port 5179 then open /ui-lab.html?scene=settings&theme=dark
 */
import { createRoot } from 'react-dom/client';
import 'glisse/styles.css';
import './styles/base.css';
import App from './App';
import {
  DEFAULT_SETTINGS,
  type AccentPreference,
  type AppSettings,
  type DownloadTask,
  type ThemePreference,
} from '@shared/types';
import type {
  ApiAuditEntry,
  AboutInfo,
  BootstrapPayload,
  DuplicateGroup,
  SubscriptionFeed,
  TrafficSnapshot,
} from '@shared/ipc';
import type { ToolInfo } from '@shared/tools';

const params = new URLSearchParams(location.search);
const scene = params.get('scene') || 'main';
const theme = (params.get('theme') as ThemePreference) || 'light';
const accent = (params.get('accent') as AccentPreference) || 'blue';
const reduce = params.get('reduce') === '1';
const now = new Date();
const iso = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();

const base = 'D:\\Downloads\\LocalDM';
const tasks: DownloadTask[] = [
  {
    id: 't1',
    url: 'https://example.com/interstellar-2160p.mkv',
    title: 'Interstellar (2014) 2160p HDR',
    filename: 'Interstellar.2014.2160p.HDR.mkv',
    savePath: `${base}\\Video\\Interstellar.2014.2160p.HDR.mkv`,
    category: 'video',
    status: 'downloading',
    totalBytes: 25_000_000_000,
    doneBytes: 14_250_000_000,
    speedBps: 28_400_000,
    etaSeconds: 379,
    canResume: true,
    mediaKind: 'video-platform',
    segments: [
      { start: 0, end: 4_200_000_000, done: 4_200_000_000 },
      { start: 4_200_000_000, end: 10_000_000_000, done: 6_980_000_000 },
      { start: 10_000_000_000, end: 20_000_000_000, done: 3_070_000_000 },
    ],
    headers: {},
    priority: 0,
    createdAt: iso(18),
    updatedAt: iso(0.1),
  },
  {
    id: 't2',
    url: 'https://example.com/music/ambient-live.flac',
    title: 'Ambient Live Session',
    filename: 'Ambient.Live.Session.2026.flac',
    savePath: `${base}\\Music\\Ambient.Live.Session.2026.flac`,
    category: 'music',
    status: 'downloading',
    totalBytes: 486_000_000,
    doneBytes: 162_000_000,
    speedBps: 4_100_000,
    etaSeconds: 79,
    canResume: true,
    mediaKind: 'direct',
    segments: [{ start: 0, end: 486_000_000, done: 162_000_000 }],
    headers: {},
    priority: 1,
    createdAt: iso(12),
    updatedAt: iso(0.1),
  },
  {
    id: 't3',
    url: 'https://example.com/lecture/masterclass.m3u8',
    title: 'Design Masterclass',
    filename: 'Design.Masterclass.1080p.mp4',
    savePath: `${base}\\Video\\Design.Masterclass.1080p.mp4`,
    category: 'video',
    status: 'merging',
    totalBytes: 2_400_000_000,
    doneBytes: 2_210_000_000,
    speedBps: 0,
    etaSeconds: null,
    canResume: true,
    mediaKind: 'video-platform',
    segments: [],
    headers: {},
    priority: 1,
    createdAt: iso(32),
    updatedAt: iso(0.2),
  },
  {
    id: 't4',
    url: 'https://example.com/archive/design-assets.zip',
    title: 'Design assets bundle',
    filename: 'design-assets-2026.zip',
    savePath: `${base}\\Archive\\design-assets-2026.zip`,
    category: 'archive',
    status: 'paused',
    totalBytes: 1_280_000_000,
    doneBytes: 614_400_000,
    speedBps: 0,
    etaSeconds: null,
    canResume: true,
    mediaKind: 'direct',
    segments: [],
    headers: {},
    priority: 2,
    createdAt: iso(50),
    updatedAt: iso(6),
  },
  {
    id: 't5',
    url: 'https://example.com/tools/LocalDM-Setup-1.3.0.exe',
    title: 'LocalDM Setup 1.3.0',
    filename: 'LocalDM-Setup-1.3.0.exe',
    savePath: `${base}\\Program\\LocalDM-Setup-1.3.0.exe`,
    category: 'program',
    status: 'completed',
    totalBytes: 92_400_000,
    doneBytes: 92_400_000,
    speedBps: 0,
    etaSeconds: 0,
    canResume: false,
    mediaKind: 'direct',
    segments: [],
    headers: {},
    priority: 1,
    createdAt: iso(140),
    updatedAt: iso(131),
  },
  {
    id: 't6',
    url: 'https://example.com/docs/quarterly-report.pdf',
    title: 'Quarterly report PDF',
    filename: 'quarterly-report-2026Q4.pdf',
    savePath: `${base}\\Document\\quarterly-report-2026Q4.pdf`,
    category: 'document',
    status: 'failed',
    totalBytes: 18_600_000,
    doneBytes: 7_100_000,
    speedBps: 0,
    etaSeconds: null,
    canResume: true,
    mediaKind: 'direct',
    segments: [],
    headers: {},
    priority: 1,
    error: 'HTTP 403 Forbidden: remote server rejected the range request. 请检查请求头 Cookie 或稍后重试。',
    createdAt: iso(90),
    updatedAt: iso(80),
  },
];

const feeds: SubscriptionFeed[] = [
  {
    id: 'f1',
    name: '少数派 RSS',
    url: 'https://sspai.com/feed',
    enabled: true,
    intervalMinutes: 120,
    includeKeywords: '下载,效率',
    excludeKeywords: '播客',
    useRegex: false,
    autoDownload: true,
    downloadMode: 'enclosure',
    priority: 1,
    lastCheckedAt: iso(24),
    lastFound: 2,
    seenCount: 48,
  },
  {
    id: 'f2',
    name: 'Hugging Face Daily Papers',
    url: 'https://huggingface.co/papers/rss',
    enabled: false,
    intervalMinutes: 360,
    includeKeywords: '',
    excludeKeywords: '',
    useRegex: false,
    autoDownload: false,
    downloadMode: 'link',
    priority: 2,
    seenCount: 12,
  },
];

const duplicateGroups: DuplicateGroup[] = [
  {
    sha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    totalBytes: 2_560_000_000,
    suggestedKeep: `${base}\\Archive\\design-assets-2026.zip`,
    files: [
      {
        path: `${base}\\Archive\\design-assets-2026.zip`,
        name: 'design-assets-2026.zip',
        size: 1_280_000_000,
        createdAt: iso(180),
      },
      {
        path: `${base}\\Archive\\design-assets-2026 (1).zip`,
        name: 'design-assets-2026 (1).zip',
        size: 1_280_000_000,
        createdAt: iso(24),
      },
    ],
  },
  {
    sha256: '2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae',
    totalBytes: 486_000_000,
    suggestedKeep: `${base}\\Music\\Ambient.Live.Session.2026.flac`,
    files: [
      {
        path: `${base}\\Music\\Ambient.Live.Session.2026.flac`,
        name: 'Ambient.Live.Session.2026.flac',
        size: 486_000_000,
        createdAt: iso(900),
      },
      {
        path: `${base}\\Music\\Ambient.Live.Session.2026.copy.flac`,
        name: 'Ambient.Live.Session.2026.copy.flac',
        size: 486_000_000,
        createdAt: iso(420),
      },
      {
        path: `${base}\\Music\\Ambient.Live.Session.2026.backup.flac`,
        name: 'Ambient.Live.Session.2026.backup.flac',
        size: 486_000_000,
        createdAt: iso(280),
      },
    ],
  },
];

const tools: ToolInfo[] = [
  {
    kind: 'yt-dlp',
    label: 'yt-dlp',
    path: 'C:\\Users\\Administrator\\AppData\\Roaming\\LocalDM\\bin\\yt-dlp.exe',
    exists: true,
    version: '2026.12.10',
    source: 'managed',
  },
  {
    kind: 'ffmpeg',
    label: 'ffmpeg',
    path: 'C:\\Users\\Administrator\\AppData\\Roaming\\LocalDM\\bin\\ffmpeg.exe',
    exists: true,
    version: '7.1.1',
    source: 'managed',
  },
  {
    kind: 'aria2c',
    label: 'aria2c',
    path: 'C:\\Users\\Administrator\\AppData\\Roaming\\LocalDM\\bin\\aria2c.exe',
    exists: false,
    source: 'missing',
  },
];

const settings: AppSettings = {
  ...DEFAULT_SETTINGS,
  downloadDir: base,
  theme,
  accent,
  onboardingDone: scene !== 'onboarding',
  reduceTransparency: scene === 'main-reduce' || reduce,
  httpProxy: 'http://127.0.0.1:7890',
  proxyHost: '127.0.0.1',
  proxyPort: '7890',
  ytdlpPath: tools[0].path,
  ffmpegPath: tools[1].path,
  aria2cPath: tools[2].path,
  maxConnections: 8,
  maxConcurrentTasks: 3,
  maxRetryCount: 2,
  retryDelayMs: 3000,
  scheduleLimitBps: 2 * 1024 * 1024,
  systemTakeoverEnabled: true,
  clipboardTakeoverEnabled: true,
  takeoverEnabled: true,
  hotkeyShowWindow: 'Ctrl+Alt+D',
  hotkeyPauseAll: 'Ctrl+Alt+P',
  archiveDir: 'D:\\Downloads\\Archive',
};

const about: AboutInfo = {
  version: '1.4.0',
  electron: '38.2.0',
  chrome: '140.0.7339.207',
  node: '22.20.0',
  platform: 'win32 x64',
  userDataDir: 'C:\\Users\\Administrator\\AppData\\Roaming\\LocalDM',
  appPath: 'D:\\Apps\\LocalDM\\LocalDM.exe',
  apiPort: 37280,
  httpProxy: settings.httpProxy,
  disclaimer: 'LocalDM 仅用于个人合法下载。',
  extensionPath: 'D:\\Apps\\LocalDM\\resources\\extension',
  downloadMode: 'adaptive',
};

const traffic: TrafficSnapshot = {
  totalBytes: 1_286_400_000_000,
  todayBytes: 12_640_000_000,
  byDay: [],
  activeBps: 32_500_000,
  globalSamples: [],
  taskSamples: {},
};

const audit: ApiAuditEntry[] = [
  { ts: Date.now() - 12_000, method: 'GET', path: '/api/v1/tasks', status: 200 },
  { ts: Date.now() - 48_000, method: 'POST', path: '/api/v1/tasks', status: 201 },
  { ts: Date.now() - 96_000, method: 'GET', path: '/api/v1/health', status: 200 },
];

const menuHandlers = new Set<(action: 'add-url' | 'settings' | 'about') => void>();
const taskHandlers = new Set<(list: DownloadTask[]) => void>();
const emitMenu = (action: 'add-url' | 'settings' | 'about') => {
  for (const handler of menuHandlers) handler(action);
};
const noop = () => undefined;
const resolved = <T,>(value: T) => Promise.resolve(value);

const bridge = {
  getBootstrap: () =>
    resolved<BootstrapPayload>({
      appName: 'LocalDM',
      settings,
      health: {
        apiPort: 37280,
        tokenRequired: true,
        ytdlpAvailable: true,
        ffmpegAvailable: true,
        aria2cAvailable: true,
        systemTakeoverEnabled: true,
      },
      tokenPreview: 'ldm_••••7f3a',
      apiToken: 'ldm_demo_token_value_1234567890',
      userDataDir: about.userDataDir,
      about,
    }),
  saveSettings: (partial: Partial<AppSettings>) => resolved({ ...settings, ...partial }),
  listTasks: () => resolved(tasks),
  onTasksUpdated: (cb: (list: DownloadTask[]) => void) => {
    taskHandlers.add(cb);
    window.setTimeout(() => cb(tasks), 20);
    return () => taskHandlers.delete(cb);
  },
  onTrafficUpdated: (cb: (snapshot: TrafficSnapshot) => void) => {
    window.setTimeout(() => cb(traffic), 20);
    return noop;
  },
  onSubscriptionsUpdated: (cb: (list: SubscriptionFeed[]) => void) => {
    window.setTimeout(() => cb(feeds), 20);
    return noop;
  },
  onUpdateAvailable: () => noop,
  getTraffic: () => resolved(traffic),
  listSubscriptions: () => resolved(feeds),
  onMenuAction: (cb: (action: 'add-url' | 'settings' | 'about') => void) => {
    menuHandlers.add(cb);
    return () => menuHandlers.delete(cb);
  },
  getExtensionStatus: () =>
    resolved({ manifestExists: true, lastSeenAt: Date.now() - 5_000, version: '1.3.0' }),
  pauseTask: () => resolved(true),
  resumeTask: () => resolved(true),
  pauseAllTasks: () => resolved(undefined),
  resumeAllTasks: () => resolved(undefined),
  clearFinishedTasks: () => resolved(undefined),
  clearFailedTasks: () => resolved(undefined),
  retryTask: () => resolved(true),
  removeTask: () => resolved(undefined),
  cancelTask: () => resolved(undefined),
  setTaskPriority: () => resolved(undefined),
  setTaskSpeedLimit: () => resolved(undefined),
  setTaskMediaQuality: () => resolved(undefined),
  copyText: () => resolved(undefined),
  openPath: () => resolved(undefined),
  showItemInFolder: () => resolved(undefined),
  chooseDirectory: () => resolved('D:\\Downloads\\LocalDM\\New'),
  exportSettings: () => resolved('D:\\Downloads\\LocalDM-settings.json'),
  importSettings: () => resolved(null),
  resetSettings: () => resolved(null),
  exportDiagnostics: () => resolved('D:\\Downloads\\LocalDM-diagnostics.zip'),
  testProxy: () => resolved({ ok: true, latencyMs: 86, ip: '203.0.113.24' }),
  resetApiToken: () => resolved('ldm_new_token_value_demo_1234567890'),
  exportTasks: () => resolved('D:\\Downloads\\LocalDM-tasks.json'),
  importTasks: () => resolved(null),
  scanDuplicates: () => resolved(duplicateGroups),
  trashDuplicateFiles: () => resolved(2),
  checkTools: () => resolved(tools),
  onToolsProgress: () => noop,
  installTool: () => resolved(tools),
  getApiAudit: () => resolved(audit),
  saveSubscription: () => resolved(feeds),
  removeSubscription: () => resolved(feeds),
  checkSubscriptions: () => resolved([{ feedId: 'f1', added: 1, matched: 2 }]),
  probeMediaFormats: () =>
    resolved({
      title: 'Interstellar (2014)',
      formats: [
        { formatId: '1', note: '1080p', height: 1080 },
        { formatId: '2', note: '2160p', height: 2160 },
      ],
    }),
  probePlaylist: () => resolved(null),
  checkDuplicate: () => resolved({ active: [], completed: [] }),
  addTaskUrl: () => resolved({ id: 'x' }),
  addTorrentFile: () => resolved({ id: 'x' }),
  checkUpdate: () =>
    resolved({
      currentVersion: '1.4.0',
      latestVersion: '1.4.0',
      hasUpdate: false,
      notes: '',
      htmlUrl: '',
      publishedAt: iso(1000),
      assets: [],
    }),
  onUpdateProgress: () => noop,
  openUpdateFile: () => resolved(undefined),
  onAddTorrent: () => noop,
};

(window as unknown as { localdm: unknown }).localdm = bridge;
(window as unknown as { __labMenu: typeof emitMenu }).__labMenu = emitMenu;

function clickByText(selector: string, text: string): boolean {
  const el = Array.from(document.querySelectorAll<HTMLElement>(selector)).find((node) =>
    (node.textContent || '').includes(text),
  );
  if (!el) return false;
  el.click();
  return true;
}

function runScene(): void {
  if (scene === 'settings') {
    emitMenu('settings');
    return;
  }
  if (scene === 'settings-advanced' || scene === 'settings-system') {
    emitMenu('settings');
    window.setTimeout(
      () => clickByText('.settings-nav-item', scene === 'settings-advanced' ? '进阶' : '系统'),
      700,
    );
    return;
  }
  if (scene === 'settings-appearance') {
    emitMenu('settings');
    window.setTimeout(() => {
      const panel = document.querySelector<HTMLElement>('.settings-panel');
      if (panel) panel.scrollTop = panel.scrollHeight;
    }, 900);
    return;
  }
  if (scene === 'about') {
    emitMenu('about');
    return;
  }
  if (scene === 'add' || scene === 'add-advanced') {
    emitMenu('add-url');
    if (scene === 'add-advanced') {
      window.setTimeout(() => clickByText('.advanced-toggle', '高级选项'), 700);
    }
    return;
  }
  if (scene === 'detail' || scene === 'detail-limit') {
    window.setTimeout(() => {
      const row = document.querySelector<HTMLElement>('.task-row');
      row?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      if (scene === 'detail-limit') {
        window.setTimeout(() => clickByText('.task-tabs .lg-tab', '速度限制'), 800);
      }
    }, 700);
    return;
  }
  if (scene === 'delete') {
    window.setTimeout(() => {
      const box = document.querySelector<HTMLInputElement>('.task-row .ldm-checkbox');
      box?.click();
      window.setTimeout(() => clickByText('.toolbar button', '删除选中'), 350);
    }, 700);
    return;
  }
  if (scene === 'subs') {
    window.setTimeout(() => clickByText('.side-item', '订阅'), 700);
    return;
  }
  if (scene === 'dups' || scene === 'dups-scan') {
    window.setTimeout(() => {
      clickByText('.side-item', '重复');
      if (scene === 'dups-scan') {
        window.setTimeout(() => clickByText('.duplicates-actions button', '扫描重复文件'), 800);
      }
    }, 700);
  }
}

window.setTimeout(runScene, 450);

createRoot(document.getElementById('root')!).render(<App />);