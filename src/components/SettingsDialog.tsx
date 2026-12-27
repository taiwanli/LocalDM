import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { SegmentedControl } from 'glisse';
import { motion } from 'motion/react';
import { SPRING_SNAPPY } from '../utils/motion';
import type {
  AccentPreference,
  AfterAllCompleteAction,
  AppLanguage,
  AppSettings,
  DownloadMode,
  DuplicatePolicy,
  MediaAudioFormat,
  MediaQuality,
  ThemePreference,
  UpdateChannel,
} from '@shared/types';
import {
  ACCENT_LABELS,
  AFTER_ALL_COMPLETE_LABELS,
  APP_LANGUAGE_LABELS,
  DUPLICATE_POLICY_LABELS,
  DOWNLOAD_MODE_LABELS,
  DOWNLOAD_MODE_PRESETS,
  MEDIA_AUDIO_FORMAT_LABELS,
  MEDIA_QUALITY_LABELS,
  UPDATE_CHANNEL_LABELS,
} from '@shared/types';
import type { ApiAuditEntry, PluginAuditEntry, PluginInfo, ProxyTestResult, TaskImportResult, WebhookDeliveryInfo } from '@shared/ipc';
import { TRANSCODE_PRESETS } from '@shared/mediaPresets';
import type { ToolInfo, ToolKind, ToolProgress } from '@shared/tools';
import { TOOL_SETTINGS_KEYS } from '@shared/tools';
import { buildProxyUrl, parseProxyUrl } from '@shared/proxy';
import { formatBytes } from '../utils/format';
import { t } from '../i18n';
import { DialogShell } from './ui/DialogShell';
import { AppButton } from './ui/AppButton';
import { Icon } from './ui/Icon';

interface Props {
  settings: AppSettings;
  onClose: () => void;
  onSave: (partial: Partial<AppSettings>) => Promise<void>;
  extensionHint?: string;
  extensionConnected?: boolean;
  onOpenLogs?: () => void;
  onChooseDirectory?: () => Promise<string | null>;
  onExportSettings?: () => Promise<string | null>;
  onImportSettings?: () => Promise<AppSettings | null>;
  onResetSettings?: () => Promise<AppSettings | null>;
  onExportDiagnostics?: () => Promise<string | null>;
  onSettingsReplaced?: (settings: AppSettings) => void;
  onTestProxy?: (proxyUrl: string) => Promise<ProxyTestResult>;
  onResetApiToken?: () => Promise<string>;
  onExportTasks?: () => Promise<string | null>;
  onImportTasks?: () => Promise<TaskImportResult | null>;
  /** Preselect a settings panel when opened from a diagnostic action. */
  initialPanel?: PanelId;
}

type PanelId = 'general' | 'advanced' | 'system';

const THEME_OPTIONS: { id: ThemePreference; label: string }[] = [
  { id: 'follow', label: '跟随系统' },
  { id: 'light', label: '浅色' },
  { id: 'dark', label: '深色' },
];

const PANELS: { id: PanelId; label: string; desc: string }[] = [
  { id: 'general', label: '常规', desc: '目录 · 完成动作 · 外观' },
  { id: 'advanced', label: '进阶', desc: '连接 · 代理 · 媒体 · BT' },
  { id: 'system', label: '系统', desc: '托管 · 托盘 · API' },
];

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

export function SettingsDialog({
  settings,
  onClose,
  onSave,
  extensionHint,
  extensionConnected,
  onOpenLogs,
  onChooseDirectory,
  onExportSettings,
  onImportSettings,
  onResetSettings,
  onExportDiagnostics,
  onSettingsReplaced,
  onTestProxy,
  onResetApiToken,
  onExportTasks,
  onImportTasks,
  initialPanel = 'general',
}: Props) {
  const [draft, setDraft] = useState<AppSettings>({
    ...settings,
    accent: settings.accent || 'blue',
    enableBt: settings.enableBt !== false,
    aria2cPath: settings.aria2cPath || '',
    btTrackers: settings.btTrackers || '',
    btTrackerSubscribeUrl: settings.btTrackerSubscribeUrl || '',
    btSeedRatio: settings.btSeedRatio ?? 0,
    btSeedTimeMin: settings.btSeedTimeMin ?? 0,
    btUploadLimitBps: settings.btUploadLimitBps ?? 0,
    btSelectFiles: settings.btSelectFiles || '',
    webhookUrl: settings.webhookUrl || '',
    webhookSecret: settings.webhookSecret || '',
    webhookEvents: settings.webhookEvents || 'completed,failed',
    pluginsEnabled: settings.pluginsEnabled !== false,
    btMetadataTimeoutSec: settings.btMetadataTimeoutSec ?? 180,
    hfCookie: settings.hfCookie || '',
    hfToken: settings.hfToken || '',
    siteHeaders: settings.siteHeaders || '',
    httpProxy: settings.httpProxy || '',
    proxyType: settings.proxyType || 'http',
    proxyHost: settings.proxyHost || '',
    proxyPort: settings.proxyPort || '',
    proxyUser: settings.proxyUser || '',
    proxyPass: settings.proxyPass || '',
    autoLaunch: Boolean(settings.autoLaunch),
    systemTakeoverEnabled: Boolean(settings.systemTakeoverEnabled),
    clipboardTakeoverEnabled: Boolean(settings.clipboardTakeoverEnabled),
    adaptiveDegrade: settings.adaptiveDegrade !== false,
    cookieBrowser: settings.cookieBrowser || '',
    cookieFile: settings.cookieFile || '',
    downloadMode: (settings.downloadMode || 'adaptive') as DownloadMode,
    askVideoQuality: Boolean(settings.askVideoQuality),
    useNativeHls: settings.useNativeHls !== false,
    archiveOnComplete: Boolean(settings.archiveOnComplete),
    archiveDir: settings.archiveDir || '',
    postExtractArchive: Boolean(settings.postExtractArchive),
    postExtractDir: settings.postExtractDir || '',
    postTranscodeEnabled: Boolean(settings.postTranscodeEnabled),
    postTranscodeTarget: settings.postTranscodeTarget || 'mp4',
    postTranscodeHardware: settings.postTranscodeHardware === 'off' ? 'off' : 'auto',
    pluginsRequireSignature: Boolean(settings.pluginsRequireSignature),
    pluginsTrustedKeys: settings.pluginsTrustedKeys || '',
    workflowsEnabled: settings.workflowsEnabled !== false,
    workflowCommandWhitelist: settings.workflowCommandWhitelist || '',
    remoteAccessEnabled: Boolean(settings.remoteAccessEnabled),
    remoteAccessPort: settings.remoteAccessPort || 37281,
    remoteAccessAllowPublic: Boolean(settings.remoteAccessAllowPublic),
    cleanupEnabled: Boolean(settings.cleanupEnabled),
    cleanupRetentionDays: settings.cleanupRetentionDays ?? 30,
    cleanupDeleteFiles: Boolean(settings.cleanupDeleteFiles),
    btTrackerRefreshHours: settings.btTrackerRefreshHours ?? 24,
    afterAllComplete: settings.afterAllComplete || 'none',
    duplicatePolicy: settings.duplicatePolicy || 'ask',
    scheduleEnabled: Boolean(settings.scheduleEnabled),
    scheduleStart: settings.scheduleStart || '09:00',
    scheduleEnd: settings.scheduleEnd || '18:00',
    scheduleLimitBps: settings.scheduleLimitBps || 0,
    language: settings.language || 'zh',
    reduceTransparency: Boolean(settings.reduceTransparency),
  });
  const [panel, setPanel] = useState<PanelId>(initialPanel);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [proxyTestBusy, setProxyTestBusy] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<string | null>(null);
  const [apiTokenValue, setApiTokenValue] = useState<string>('');
  const [trackerBusy, setTrackerBusy] = useState(false);
  const [trackerMessage, setTrackerMessage] = useState<string | null>(null);
  const [auditEntries, setAuditEntries] = useState<ApiAuditEntry[] | null>(null);
  const [webhookDeliveries, setWebhookDeliveries] = useState<WebhookDeliveryInfo[] | null>(null);
  const [pluginList, setPluginList] = useState<PluginInfo[] | null>(null);
  const [pluginAudit, setPluginAudit] = useState<PluginAuditEntry[] | null>(null);
  const [automationBusy, setAutomationBusy] = useState<string | null>(null);
  const [automationMessage, setAutomationMessage] = useState<string | null>(null);

  const reloadWebhookDeliveries = () => {
    if (!window.localdm?.listWebhookDeliveries) return;
    void window.localdm
      .listWebhookDeliveries()
      .then((rows) => setWebhookDeliveries(rows))
      .catch(() => setWebhookDeliveries([]));
  };

  const reloadPlugins = () => {
    if (!window.localdm?.listPlugins) return;
    void window.localdm
      .listPlugins()
      .then((rows) => setPluginList(rows))
      .catch(() => setPluginList([]));
  };

  const reloadPluginAudit = () => {
    if (!window.localdm?.listPluginAudit) return;
    void window.localdm
      .listPluginAudit(80)
      .then((rows) => setPluginAudit(rows))
      .catch(() => setPluginAudit([]));
  };

  const proxyDisplay = useMemo(
    () =>
      buildProxyUrl({
        proxyEnabled: true,
        proxyType: draft.proxyType,
        proxyHost: draft.proxyHost,
        proxyPort: draft.proxyPort,
        proxyUser: draft.proxyUser,
        proxyPass: draft.proxyPass,
      }) || draft.httpProxy,
    [draft.proxyType, draft.proxyHost, draft.proxyPort, draft.proxyUser, draft.proxyPass, draft.httpProxy],
  );

  const update = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  useEffect(() => {
    if (panel !== 'system' || !window.localdm?.getApiAudit) return;
    if (auditEntries !== null) return;
    void window.localdm
      .getApiAudit()
      .then((entries) => setAuditEntries(entries))
      .catch(() => setAuditEntries([]));
  }, [panel, auditEntries]);

  useEffect(() => {
    if (panel !== 'system') return;
    reloadWebhookDeliveries();
    reloadPlugins();
  }, [panel]);

  const handleSubmit = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const partial: Partial<AppSettings> = {
        downloadDir: draft.downloadDir.trim() || settings.downloadDir,
        maxConnections: clampInt(draft.maxConnections, 1, 64, 32),
        maxConnectionsPerServer: clampInt(draft.maxConnectionsPerServer, 1, 64, 32),
        minSegmentBytes: clampInt(draft.minSegmentBytes, 64 * 1024, 64 * 1024 * 1024, 1024 * 1024),
        maxConcurrentTasks: clampInt(draft.maxConcurrentTasks, 1, 16, 3),
        globalSpeedLimitBps: Math.max(0, Math.floor(draft.globalSpeedLimitBps || 0)),
        theme: draft.theme,
        apiPort: clampInt(draft.apiPort, 1024, 65535, 37280),
        ytdlpPath: draft.ytdlpPath.trim(),
        ffmpegPath: draft.ffmpegPath.trim(),
        defaultMediaQuality: draft.defaultMediaQuality || 'best',
        enableBrowserCapture: draft.enableBrowserCapture,
        takeoverEnabled: draft.takeoverEnabled,
        notifyOnComplete: draft.notifyOnComplete,
        openFolderOnComplete: draft.openFolderOnComplete,
        httpProxy: proxyDisplay.trim(),
        proxyType: draft.proxyType,
        proxyHost: draft.proxyHost.trim(),
        proxyPort: String(draft.proxyPort || '').trim(),
        proxyUser: draft.proxyUser || '',
        proxyPass: draft.proxyPass || '',
        autoLaunch: draft.autoLaunch,
        maxRetryCount: clampInt(draft.maxRetryCount, 0, 10, 2),
        retryDelayMs: clampInt(draft.retryDelayMs, 0, 600_000, 3000),
        hfCookie: draft.hfCookie.trim(),
        hfToken: draft.hfToken.trim(),
        siteHeaders: (draft.siteHeaders || '').trim(),
        minimizeToTray: draft.minimizeToTray,
        requireApiToken: draft.requireApiToken,
        aria2cPath: draft.aria2cPath.trim(),
        enableBt: draft.enableBt,
        btTrackers: draft.btTrackers || '',
        btTrackerSubscribeUrl: (draft.btTrackerSubscribeUrl || '').trim(),
        btSeedRatio: Math.max(0, Number(draft.btSeedRatio) || 0),
        btSeedTimeMin: Math.max(0, Math.floor(Number(draft.btSeedTimeMin) || 0)),
        btUploadLimitBps: Math.max(0, Math.floor(Number(draft.btUploadLimitBps) || 0)),
        btSelectFiles: (draft.btSelectFiles || '').trim(),
        webhookUrl: (draft.webhookUrl || '').trim(),
        webhookSecret: draft.webhookSecret || '',
        webhookEvents: (draft.webhookEvents || 'completed,failed').trim(),
        pluginsEnabled: draft.pluginsEnabled !== false,
        btMetadataTimeoutSec: draft.btMetadataTimeoutSec ?? 180,
        accent: draft.accent || 'blue',
        systemTakeoverEnabled: draft.systemTakeoverEnabled,
        clipboardTakeoverEnabled: draft.clipboardTakeoverEnabled,
        adaptiveDegrade: draft.adaptiveDegrade !== false,
        cookieBrowser: draft.cookieBrowser || '',
        cookieFile: (draft.cookieFile || '').trim(),
        downloadMode: draft.downloadMode || 'adaptive',
        askVideoQuality: draft.askVideoQuality,
        useNativeHls: draft.useNativeHls,
        archiveOnComplete: draft.archiveOnComplete,
        archiveDir: draft.archiveDir.trim(),
        postExtractArchive: Boolean(draft.postExtractArchive),
        postExtractDir: (draft.postExtractDir || '').trim(),
        postTranscodeEnabled: Boolean(draft.postTranscodeEnabled),
        postTranscodeTarget: draft.postTranscodeTarget || 'mp4',
        postTranscodeHardware: draft.postTranscodeHardware === 'off' ? 'off' : 'auto',
        pluginsRequireSignature: Boolean(draft.pluginsRequireSignature),
        pluginsTrustedKeys: (draft.pluginsTrustedKeys || '').trim(),
        workflowsEnabled: draft.workflowsEnabled !== false,
        workflowCommandWhitelist: (draft.workflowCommandWhitelist || '').trim(),
        remoteAccessEnabled: Boolean(draft.remoteAccessEnabled),
        remoteAccessPort: clampInt(Number(draft.remoteAccessPort) || 37281, 1024, 65535, 37281),
        remoteAccessAllowPublic: Boolean(draft.remoteAccessAllowPublic),
        cleanupEnabled: Boolean(draft.cleanupEnabled),
        cleanupRetentionDays: clampInt(Number(draft.cleanupRetentionDays) || 30, 1, 3650, 30),
        cleanupDeleteFiles: Boolean(draft.cleanupDeleteFiles),
        btTrackerRefreshHours: clampInt(Number(draft.btTrackerRefreshHours ?? 24) || 0, 0, 168, 24),
        afterAllComplete: draft.afterAllComplete || 'none',
        duplicatePolicy: draft.duplicatePolicy || 'ask',
        scheduleEnabled: draft.scheduleEnabled,
        scheduleStart: draft.scheduleStart || '09:00',
        scheduleEnd: draft.scheduleEnd || '18:00',
        scheduleLimitBps: Math.max(0, Math.floor((draft.scheduleLimitBps || 0))),
        language: draft.language === 'en' ? 'en' : 'zh',
        updateChannel: draft.updateChannel === 'prerelease' ? 'prerelease' : 'stable',
        updateAutoCheck: draft.updateAutoCheck !== false,
        updateAutoDownload: Boolean(draft.updateAutoDownload),
        mediaSubtitles: Boolean(draft.mediaSubtitles),
        mediaThumbnail: Boolean(draft.mediaThumbnail),
        mediaAudioFormat: draft.mediaAudioFormat || '',
        proxyBypassDomains: (draft.proxyBypassDomains || '').trim(),
        apiReadOnly: Boolean(draft.apiReadOnly),
        hotkeyShowWindow: (draft.hotkeyShowWindow || '').trim(),
        hotkeyPauseAll: (draft.hotkeyPauseAll || '').trim(),
        reduceTransparency: Boolean(draft.reduceTransparency),
      };
      await onSave(partial);
      setMessage('已保存');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <DialogShell
      title={t('设置')}
      subtitle={`${t('当前页')}：${PANELS.find((p) => p.id === panel)?.desc || ''}`}
      icon={<Icon name="settings" size={18} />}
      width={880}
      maxHeight="min(90vh, 820px)"
      onClose={onClose}
      busy={saving}
      className="settings-dialog"
      footer={
        <>
          {message && <span className="settings-msg">{message}</span>}
          {onOpenLogs && (
            <AppButton variant="glass" size="md" icon={<Icon name="folderOpen" size={14} />} onClick={onOpenLogs}>
              {t('日志')}
            </AppButton>
          )}
          <AppButton variant="glass" size="md" onClick={onClose} disabled={saving}>
            {t('取消')}
          </AppButton>
          <AppButton
            variant="primary"
            size="md"
            icon={<Icon name="check" size={15} />}
            loading={saving}
            disabled={saving}
            onClick={() => void handleSubmit()}
          >
            {saving ? t('保存中…') : t('保存')}
          </AppButton>
        </>
      }
    >
      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分组">
          {PANELS.map((item) => {
            const active = panel === item.id;
            return (
              <button
                key={item.id}
                type="button"
                className={`settings-nav-item${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => setPanel(item.id)}
              >
                {active && (
                  <motion.span
                    layoutId="settings-active-pill"
                    className="settings-nav-pill"
                    transition={SPRING_SNAPPY}
                  />
                )}
                <span className="settings-nav-inner">
                  <Icon
                    name={item.id === 'general' ? 'settings' : item.id === 'advanced' ? 'layers' : 'cube'}
                    size={15}
                  />
                  <span className="settings-nav-text">
                    <span className="settings-nav-label">{item.label}</span>
                    <span className="settings-nav-desc">{item.desc}</span>
                  </span>
                </span>
              </button>
            );
          })}
        </nav>

        <div className="settings-panel settings-scroll">
          {panel === 'general' && (
              <>
                <section className="group">
                  <div className="group-title">下载目录与行为</div>
                  <label className="field">
                    <span>下载目录</span>
                    <input
                      className="input"
                      value={draft.downloadDir}
                      onChange={(event) => update('downloadDir', event.target.value)}
                      spellCheck={false}
                    />
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.adaptiveDegrade}
                      onChange={(event) => update('adaptiveDegrade', event.target.checked)}
                    />
                    <span>
                      限流时自动降并发
                      <em>（567/403/429 冷却并减少连接，推荐开启）</em>
                    </span>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.notifyOnComplete}
                      onChange={(event) => update('notifyOnComplete', event.target.checked)}
                    />
                    <span>下载完成后通知</span>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.openFolderOnComplete}
                      onChange={(event) => update('openFolderOnComplete', event.target.checked)}
                    />
                    <span>完成后打开所在文件夹</span>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.archiveOnComplete}
                      onChange={(event) => update('archiveOnComplete', event.target.checked)}
                    />
                    <span>
                      完成后移动到归档目录
                      <em>（仅移动单个成品文件，同名文件自动追加序号）</em>
                    </span>
                  </label>
                  {draft.archiveOnComplete && (
                    <div className="dir-row">
                      <input
                        className="input mono"
                        value={draft.archiveDir}
                        onChange={(event) => update('archiveDir', event.target.value)}
                        placeholder="例如 D:\\Downloads\\Archive"
                        spellCheck={false}
                      />
                      {onChooseDirectory && (
                        <AppButton
                          variant="glass"
                          size="md"
                          icon={<Icon name="folderOpen" size={14} />}
                          onClick={() => {
                            void onChooseDirectory().then((dir) => {
                              if (dir) update('archiveDir', dir);
                            });
                          }}
                        >
                          浏览…
                        </AppButton>
                      )}
                    </div>
                  )}
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.postExtractArchive)}
                      onChange={(event) => update('postExtractArchive', event.target.checked)}
                    />
                    <span>
                      完成后自动解压 .zip
                      <em>（zip-slip / 符号链接 / 加密包防护，默认解压到同级「.extracted」目录）</em>
                    </span>
                  </label>
                  {draft.postExtractArchive && (
                    <div className="dir-row">
                      <input
                        className="input mono"
                        value={draft.postExtractDir || ''}
                        onChange={(event) => update('postExtractDir', event.target.value)}
                        placeholder="留空=压缩包所在目录；可填统一解压根目录"
                        spellCheck={false}
                      />
                      {onChooseDirectory && (
                        <AppButton
                          variant="glass"
                          size="md"
                          icon={<Icon name="folderOpen" size={14} />}
                          onClick={() => {
                            void onChooseDirectory().then((dir) => {
                              if (dir) update('postExtractDir', dir);
                            });
                          }}
                        >
                          浏览…
                        </AppButton>
                      )}
                    </div>
                  )}
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.postTranscodeEnabled)}
                      onChange={(event) => update('postTranscodeEnabled', event.target.checked)}
                    />
                    <span>
                      完成后用 ffmpeg 转码 / 提取音频
                      <em>（输出为同目录「.converted」文件，原始文件保留）</em>
                    </span>
                  </label>
                  {draft.postTranscodeEnabled && (
                    <>
                      <label className="field">
                        <span>转码预设</span>
                        <select
                          className="input"
                          value={draft.postTranscodeTarget || 'mp4'}
                          onChange={(event) =>
                            update('postTranscodeTarget', event.target.value as AppSettings['postTranscodeTarget'])
                          }
                        >
                          {TRANSCODE_PRESETS.map((preset) => (
                            <option key={preset.target} value={preset.target}>
                              {preset.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="field">
                        <span>编码硬件加速</span>
                        <select
                          className="input"
                          value={draft.postTranscodeHardware === 'off' ? 'off' : 'auto'}
                          onChange={(event) =>
                            update('postTranscodeHardware', event.target.value === 'off' ? 'off' : 'auto')
                          }
                        >
                          <option value="auto">自动（优先 NVENC / QSV / AMF，失败回退 CPU）</option>
                          <option value="off">关闭（始终使用 CPU 编码）</option>
                        </select>
                      </label>
                    </>
                  )}
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.cleanupEnabled)}
                      onChange={(event) => update('cleanupEnabled', event.target.checked)}
                    />
                    <span>
                      自动清理超过保留期的已完成/已取消任务
                      <em>（每小时检查一次；仅按任务记录时间，不影响活跃任务）</em>
                    </span>
                  </label>
                  <div className="grid-2">
                    <label className="field">
                      <span>任务保留期（天）</span>
                      <input
                        className="input mono"
                        type="number"
                        min={1}
                        max={3650}
                        value={draft.cleanupRetentionDays ?? 30}
                        onChange={(event) => update('cleanupRetentionDays', Number(event.target.value))}
                      />
                    </label>
                    <label className="check" style={{ alignSelf: 'end', marginBottom: 8 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(draft.cleanupDeleteFiles)}
                        onChange={(event) => update('cleanupDeleteFiles', event.target.checked)}
                      />
                      <span>清理任务时同时删除成品文件与后处理产物</span>
                    </label>
                  </div>
                  <div className="dir-row">
                    <AppButton
                      variant="glass"
                      size="sm"
                      loading={automationBusy === 'cleanup'}
                      onClick={() => {
                        if (!window.localdm?.runCleanup) return;
                        setAutomationBusy('cleanup');
                        setMessage(null);
                        window.localdm
                          .runCleanup()
                          .then((res) =>
                            setMessage(`已清理 ${res.removed} 个过期任务（保留期 ${res.retentionDays} 天，删除文件 ${res.deletedFiles} 个）`),
                          )
                          .catch((err: unknown) => setMessage(err instanceof Error ? err.message : String(err)))
                          .finally(() => setAutomationBusy(null));
                      }}
                    >
                      立即清理过期任务
                    </AppButton>
                  </div>
                  <label className="field">
                    <span>全部任务结束后的动作</span>
                    <select
                      className="input"
                      value={draft.afterAllComplete || 'none'}
                      onChange={(event) =>
                        update(
                          'afterAllComplete',
                          event.target.value as AfterAllCompleteAction,
                        )
                      }
                    >
                      {(Object.keys(AFTER_ALL_COMPLETE_LABELS) as AfterAllCompleteAction[]).map(
                        (key) => (
                          <option key={key} value={key}>
                            {AFTER_ALL_COMPLETE_LABELS[key]}
                          </option>
                        ),
                      )}
                    </select>
                  </label>
                  <div className="hint">
                    当队列里没有下载中、等待中、暂停或失败的任务，且至少有 1 个任务完成时触发一次。
                    选择关机后有 60 秒倒计时，可在命令行执行 shutdown /a 取消。
                  </div>
                </section>

                <section className="group">
                  <div className="group-title">{t('重复链接与定时')}</div>
                  <label className="field">
                    <span>{t('重复链接处理')}</span>
                    <select
                      className="input"
                      value={draft.duplicatePolicy || 'ask'}
                      onChange={(event) => update('duplicatePolicy', event.target.value as DuplicatePolicy)}
                    >
                      {(Object.keys(DUPLICATE_POLICY_LABELS) as DuplicatePolicy[]).map((key) => (
                        <option key={key} value={key}>
                          {t(DUPLICATE_POLICY_LABELS[key])}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="hint">
                    {t('“每次询问”仅对单条链接弹出选择；批量添加时遇到重复链接会跳过。')}
                  </div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.scheduleEnabled}
                      onChange={(event) => update('scheduleEnabled', event.target.checked)}
                    />
                    <span>
                      {t('分时段限速')}
                      <em>{t('（在设定时间段内使用下面的限速，跨午夜自动识别）')}</em>
                    </span>
                  </label>
                  {draft.scheduleEnabled && (
                    <>
                      <div className="dir-row">
                        <label className="field" style={{ flex: 1 }}>
                          <span>{t('开始时间')}</span>
                          <input
                            className="input mono"
                            type="time"
                            value={draft.scheduleStart || '09:00'}
                            onChange={(event) => update('scheduleStart', event.target.value)}
                          />
                        </label>
                        <label className="field" style={{ flex: 1 }}>
                          <span>{t('结束时间')}</span>
                          <input
                            className="input mono"
                            type="time"
                            value={draft.scheduleEnd || '18:00'}
                            onChange={(event) => update('scheduleEnd', event.target.value)}
                          />
                        </label>
                      </div>
                      <label className="field">
                        <span>{t('时间段内限速 (KB/s，0 = 不启用)')}</span>
                        <input
                          className="input mono"
                          type="number"
                          min={0}
                          value={Math.round((draft.scheduleLimitBps || 0) / 1024)}
                          onChange={(event) =>
                            update('scheduleLimitBps', Math.max(0, Number(event.target.value) || 0) * 1024)
                          }
                        />
                      </label>
                      <div className="hint">
                        {t('当前适用上限')}：{formatBytes(draft.scheduleLimitBps || 0)}/s
                      </div>
                    </>
                  )}
                </section>

                <section className="group">
                  <div className="group-title">{t('外观')}</div>
                  <label className="field">
                    <span>{t('界面语言')}</span>
                    <select
                      className="input"
                      value={draft.language || 'zh'}
                      onChange={(event) => update('language', event.target.value as AppLanguage)}
                    >
                      {(Object.keys(APP_LANGUAGE_LABELS) as AppLanguage[]).map((key) => (
                        <option key={key} value={key}>
                          {APP_LANGUAGE_LABELS[key]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="hint">{t('切换语言后点击保存，界面、菜单和托盘会立即更新。')}</div>
                  <div className="field">
                    <span>{t('主题')}</span>
                    <SegmentedControl
                      className="settings-segmented"
                      size="md"
                      items={THEME_OPTIONS.map((option) => ({ value: option.id, label: option.label }))}
                      value={draft.theme}
                      onValueChange={(value) => update('theme', value as ThemePreference)}
                      aria-label={t('主题')}
                    />
                  </div>
                  <div className="group-title" style={{ marginTop: 12 }}>
                    强调色
                  </div>
                  <div className="accent-grid" role="listbox" aria-label="强调色">
                    {(Object.keys(ACCENT_LABELS) as AccentPreference[]).map((key) => (
                      <button
                        key={key}
                        type="button"
                        role="option"
                        aria-selected={draft.accent === key}
                        className={`accent-item${draft.accent === key ? ' is-active' : ''}`}
                        onClick={() => update('accent', key)}
                      >
                        <span className="accent-dot" data-accent-swatch={key} />
                        <span>{ACCENT_LABELS[key]}</span>
                      </button>
                    ))}
                  </div>
                  <label className="check glass-switch-row">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.reduceTransparency)}
                      onChange={(event) => update('reduceTransparency', event.target.checked)}
                    />
                    <span>
                      {t('减少透明效果（关闭背景模糊与玻璃折射）')}
                      <em>{t('（低配显卡、远程桌面或觉得界面不够清晰时开启；保存后立即生效）')}</em>
                    </span>
                  </label>
                </section>

                <section className="group">
                  <div className="group-title">{t('更新与发布通道')}</div>
                  <label className="field">
                    <span>{t('更新通道')}</span>
                    <select
                      className="input"
                      value={draft.updateChannel || 'stable'}
                      onChange={(event) => update('updateChannel', event.target.value as UpdateChannel)}
                    >
                      {(Object.keys(UPDATE_CHANNEL_LABELS) as UpdateChannel[]).map((key) => (
                        <option key={key} value={key}>
                          {UPDATE_CHANNEL_LABELS[key]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.updateAutoCheck !== false}
                      onChange={(event) => update('updateAutoCheck', event.target.checked)}
                    />
                    <span>{t('后台每 6 小时检查一次更新')}</span>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.updateAutoDownload)}
                      onChange={(event) => update('updateAutoDownload', event.target.checked)}
                    />
                    <span>{t('发现新版本后自动下载安装包（不自动安装）')}</span>
                  </label>
                </section>
              </>
            )}

            {panel === 'advanced' && (
              <>
                <ToolsManager
                  onInstalled={(kind, installedPath) => update(TOOL_SETTINGS_KEYS[kind], installedPath)}
                />
                <section className="group">
                  <div className="group-title">下载模式</div>
                  <div className="hint">
                    「自适应」按设置中的连接数启动，遇限流自动降并发（推荐）。默认/均衡/极速为固定预设。
                  </div>
                  <div className="mode-grid">
                    {(['adaptive', 'default', 'balanced', 'turbo'] as DownloadMode[]).map((id) => {
                      const preset = DOWNLOAD_MODE_PRESETS[id];
                      const active = (draft.downloadMode || 'adaptive') === id;
                      const connText = preset.useSettingsConnections
                        ? `${t('连接')} ${draft.maxConnections || 8} · ${t('并发')} ${draft.maxConcurrentTasks || 3}`
                        : `${t('连接')} ${preset.maxConnections} · ${t('并发')} ${preset.maxConcurrentTasks}`;
                      return (
                        <button
                          key={id}
                          type="button"
                          className={`mode-card${active ? ' is-active' : ''}`}
                          onClick={() => update('downloadMode', id)}
                        >
                          <span className="mode-label">{DOWNLOAD_MODE_LABELS[id]}</span>
                          <span className="mode-hint">{preset.hint}</span>
                          <span className="mode-meta mono">{connText}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>
                <section className="group">
                  <div className="group-title">连接与队列</div>
                  <div className="grid-2">
                    <label className="field">
                      <span>最大分段连接数</span>
                      <input
                        className="input mono"
                        type="number"
                        min={1}
                        max={64}
                        value={draft.maxConnections}
                        onChange={(event) => update('maxConnections', Number(event.target.value))}
                      />
                    </label>
                    <label className="field">
                      <span>单服务器上限</span>
                      <input
                        className="input mono"
                        type="number"
                        min={1}
                        max={64}
                        value={draft.maxConnectionsPerServer}
                        onChange={(event) =>
                          update('maxConnectionsPerServer', Number(event.target.value))
                        }
                      />
                    </label>
                    <label className="field">
                      <span>同时任务数</span>
                      <input
                        className="input mono"
                        type="number"
                        min={1}
                        max={16}
                        value={draft.maxConcurrentTasks}
                        onChange={(event) =>
                          update('maxConcurrentTasks', Number(event.target.value))
                        }
                      />
                    </label>
                    <label className="field">
                      <span>最小分段 (字节)</span>
                      <input
                        className="input mono"
                        type="number"
                        min={65536}
                        value={draft.minSegmentBytes}
                        onChange={(event) => update('minSegmentBytes', Number(event.target.value))}
                      />
                    </label>
                    <label className="field">
                      <span>全局限速 (B/s，0=不限)</span>
                      <input
                        className="input mono"
                        type="number"
                        min={0}
                        value={draft.globalSpeedLimitBps}
                        onChange={(event) =>
                          update('globalSpeedLimitBps', Number(event.target.value))
                        }
                      />
                    </label>
                    <label className="field">
                      <span>自动重试次数</span>
                      <input
                        className="input mono"
                        type="number"
                        min={0}
                        max={10}
                        value={draft.maxRetryCount}
                        onChange={(event) => update('maxRetryCount', Number(event.target.value))}
                      />
                    </label>
                    <label className="field">
                      <span>重试间隔 (ms)</span>
                      <input
                        className="input mono"
                        type="number"
                        min={0}
                        value={draft.retryDelayMs}
                        onChange={(event) => update('retryDelayMs', Number(event.target.value))}
                      />
                    </label>
                  </div>
                </section>

                <section className="group">
                  <div className="group-title">代理</div>
                  <label className="field">
                    <span>代理地址（可整段粘贴）</span>
                    <input
                      className="input mono"
                      value={proxyDisplay}
                      onChange={(event) => {
                        const parsed = parseProxyUrl(event.target.value);
                        update('httpProxy', event.target.value);
                        update('proxyType', parsed.proxyType);
                        update('proxyHost', parsed.proxyHost);
                        update('proxyPort', parsed.proxyPort);
                        update('proxyUser', parsed.proxyUser);
                        update('proxyPass', parsed.proxyPass);
                      }}
                      placeholder="http://127.0.0.1:7890"
                      spellCheck={false}
                    />
                  </label>
                  <div className="grid-2">
                    <label className="field">
                      <span>类型</span>
                      <select
                        className="input"
                        value={draft.proxyType}
                        onChange={(e) =>
                          update('proxyType', e.target.value as AppSettings['proxyType'])
                        }
                      >
                        <option value="http">HTTP</option>
                        <option value="https">HTTPS</option>
                        <option value="socks5">SOCKS5</option>
                        <option value="socks4">SOCKS4</option>
                      </select>
                    </label>
                    <label className="field">
                      <span>主机</span>
                      <input
                        className="input mono"
                        value={draft.proxyHost}
                        onChange={(e) => update('proxyHost', e.target.value)}
                        placeholder="127.0.0.1"
                        spellCheck={false}
                      />
                    </label>
                    <label className="field">
                      <span>端口</span>
                      <input
                        className="input mono"
                        value={draft.proxyPort}
                        onChange={(e) => update('proxyPort', e.target.value)}
                        placeholder="7890"
                      />
                    </label>
                    <label className="field">
                      <span>用户名</span>
                      <input
                        className="input mono"
                        value={draft.proxyUser}
                        onChange={(e) => update('proxyUser', e.target.value)}
                      />
                    </label>
                    <label className="field">
                      <span>密码</span>
                      <input
                        className="input mono"
                        type="password"
                        value={draft.proxyPass}
                        onChange={(e) => update('proxyPass', e.target.value)}
                      />
                    </label>
                  </div>
                  <label className="field">
                    <span>{t('不走代理的域名（每行或逗号分隔，如 baidu.com）')}</span>
                    <textarea
                      className="input mono"
                      style={{ height: 64, padding: 8, resize: 'vertical' }}
                      value={draft.proxyBypassDomains || ''}
                      onChange={(e) => update('proxyBypassDomains', e.target.value)}
                      placeholder={'localhost\n*.internal.example'}
                      spellCheck={false}
                    />
                  </label>
                  <div className="dir-row">
                    {onTestProxy && (
                      <AppButton
                        variant="glass"
                        size="md"
                        icon={<Icon name="refresh" size={14} />}
                        loading={proxyTestBusy}
                        disabled={proxyTestBusy}
                        onClick={() => {
                          setProxyTestBusy(true);
                          setProxyTestResult(null);
                          const target = proxyDisplay.trim();
                          void onTestProxy(target)
                            .then((res) => {
                              setProxyTestResult(
                                res.ok
                                  ? `${t('代理可用')} · ${res.latencyMs ?? '—'} ms · IP ${res.ip || '—'}`
                                  : `${t('代理测试失败')}：${res.error || 'unknown'}`,
                              );
                            })
                            .catch((err: unknown) =>
                              setProxyTestResult(`${t('代理测试失败')}：${err instanceof Error ? err.message : String(err)}`),
                            )
                            .finally(() => setProxyTestBusy(false));
                        }}
                      >
                        {proxyTestBusy ? t('测试中…') : t('测试代理')}
                      </AppButton>
                    )}
                    {proxyTestResult && <span className="field-hint">{proxyTestResult}</span>}
                  </div>
                </section>

                <section className="group">
                  <div className="group-title">媒体与 BT</div>
                  <div className="grid-2">
                    <label className="field">
                      <span>默认清晰度</span>
                      <select
                        className="input"
                        value={draft.defaultMediaQuality || 'best'}
                        onChange={(event) =>
                          update('defaultMediaQuality', event.target.value as MediaQuality)
                        }
                      >
                        {(Object.keys(MEDIA_QUALITY_LABELS) as MediaQuality[]).map((key) => (
                          <option key={key} value={key}>
                            {MEDIA_QUALITY_LABELS[key]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>{t('默认音频提取格式')}</span>
                      <select
                        className="input"
                        value={draft.mediaAudioFormat || ''}
                        onChange={(event) =>
                          update('mediaAudioFormat', event.target.value as MediaAudioFormat)
                        }
                      >
                        <option value="">{t('不提取')}</option>
                        {(Object.keys(MEDIA_AUDIO_FORMAT_LABELS) as Array<Exclude<MediaAudioFormat, ''>>).map((key) => (
                          <option key={key} value={key}>
                            {MEDIA_AUDIO_FORMAT_LABELS[key]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span>Cookie 浏览器</span>
                      <select
                        className="input"
                        value={draft.cookieBrowser || ''}
                        onChange={(event) =>
                          update(
                            'cookieBrowser',
                            event.target.value as AppSettings['cookieBrowser'],
                          )
                        }
                      >
                        <option value="">不使用</option>
                        <option value="chrome">Chrome</option>
                        <option value="edge">Edge</option>
                        <option value="firefox">Firefox</option>
                        <option value="twinkstar">星愿浏览器 (Twinkstar)</option>
                      </select>
                      <span className="field-hint">
                        抖音等站点：请在该浏览器打开并登录 douyin.com。使用星愿时下载前请先退出星愿，否则 Cookie 库被占用会失败。
                      </span>
                    </label>
                    <label className="field">
                      <span>Cookie 文件（cookies.txt）</span>
                      <input
                        className="input mono"
                        value={draft.cookieFile || ''}
                        onChange={(event) => update('cookieFile', event.target.value)}
                        placeholder="C:\\path\\douyin-cookies.txt"
                        spellCheck={false}
                      />
                      <span className="field-hint">
                        Netscape 格式；浏览器 Cookie 解密失败时，可在抖音页用扩展导出后填这里。
                      </span>
                    </label>
                    <label className="field">
                      <span>按站点自定义请求头（JSON，可选）</span>
                      <textarea
                        className="input mono"
                        rows={4}
                        value={draft.siteHeaders || ''}
                        onChange={(event) => update('siteHeaders', event.target.value)}
                        placeholder={'{\n  "example.com": { "Referer": "https://example.com/" },\n  "*.cdn.example.com": { "X-Token": "abc" }\n}'}
                        spellCheck={false}
                        style={{ height: 'auto', minHeight: 88, paddingTop: 8, resize: 'vertical' }}
                      />
                      <span className="field-hint">
                        精确域名优先于 *. 通配子域；Cookie/Referer/User-Agent 等会随任务请求发送。保存前会严格校验 JSON 与受限请求头（Host、Content-Length 等），格式错误会直接报错并拒绝保存。含凭据的 http(s) 链接会自动转为 Basic Authorization，不把密码留在任务 URL 里。
                      </span>
                    </label>
                    <label className="field">
                      <span>yt-dlp 路径</span>
                      <input
                        className="input mono"
                        value={draft.ytdlpPath}
                        onChange={(event) => update('ytdlpPath', event.target.value)}
                        placeholder="resources/bin/yt-dlp.exe"
                        spellCheck={false}
                      />
                    </label>
                    <label className="field">
                      <span>ffmpeg 路径</span>
                      <input
                        className="input mono"
                        value={draft.ffmpegPath}
                        onChange={(event) => update('ffmpegPath', event.target.value)}
                        placeholder="resources/bin/ffmpeg.exe"
                        spellCheck={false}
                      />
                    </label>
                    <label className="field">
                      <span>aria2c 路径</span>
                      <input
                        className="input mono"
                        value={draft.aria2cPath}
                        onChange={(event) => update('aria2cPath', event.target.value)}
                        placeholder="resources/bin/aria2c.exe"
                        spellCheck={false}
                      />
                    </label>
                  </div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.enableBt}
                      onChange={(event) => update('enableBt', event.target.checked)}
                    />
                    <span>启用 BT / 磁力下载</span>
                  </label>
                  <div className="field-hint" style={{ marginBottom: 10 }}>
                    BT 使用共用 aria2 引擎（RPC）。aria2 不会自动做路由器端口映射，请在防火墙放行
                    TCP/UDP <span className="mono">51413–52413</span>
                    以提升入站 peer；否则多依赖出站连接与 DHT。
                  </div>
                  <label className="field">
                    <span>磁力元数据超时（秒，0=不超时）</span>
                    <input
                      className="input mono"
                      type="number"
                      min={0}
                      max={3600}
                      value={draft.btMetadataTimeoutSec ?? 180}
                      onChange={(event) =>
                        update('btMetadataTimeoutSec', Number(event.target.value))
                      }
                    />
                    <span className="field-hint">
                      超时仍无字节/无节点时判定资源不可用并失败，避免一直「下载中」。
                    </span>
                  </label>
                  <label className="field">
                    <span>附加 Tracker（每行一个，可选）</span>
                    <textarea
                      className="input mono"
                      rows={4}
                      value={draft.btTrackers || ''}
                      onChange={(event) => update('btTrackers', event.target.value)}
                      placeholder={'udp://tracker.example.com:1337/announce\nhttp://t.acg.rip:6699/announce'}
                      spellCheck={false}
                      style={{ height: 'auto', minHeight: 88, paddingTop: 8, resize: 'vertical' }}
                    />
                    <span className="field-hint">
                      与内置公共 tracker 合并；建议优先保留 HTTP tracker。
                    </span>
                  </label>
                  <div className="grid-2">
                    <label className="field">
                      <span>Tracker 订阅地址（HTTP/HTTPS，可选）</span>
                      <input
                        className="input mono"
                        value={draft.btTrackerSubscribeUrl || ''}
                        onChange={(event) => update('btTrackerSubscribeUrl', event.target.value)}
                        placeholder="https://example.com/trackers.txt 或 JSON"
                        spellCheck={false}
                      />
                      <span className="field-hint">
                        缓存按下方刷新间隔自动更新，也可立即更新；仅接受 udp/http/https/ws/wss tracker，最多 200 条。
                      </span>
                    </label>
                    <div className="field">
                      <span>订阅操作</span>
                      <AppButton
                        variant="glass"
                        size="sm"
                        loading={trackerBusy}
                        onClick={() => {
                          if (!window.localdm?.updateTrackerSubscription) return;
                          setTrackerBusy(true);
                          setTrackerMessage(null);
                          window.localdm
                            .updateTrackerSubscription()
                            .then((res) =>
                              setTrackerMessage(`已更新 ${res.count} 条 tracker（${new Date(res.updatedAt).toLocaleString()}）`),
                            )
                            .catch((err: unknown) =>
                              setTrackerMessage(err instanceof Error ? err.message : String(err)),
                            )
                            .finally(() => setTrackerBusy(false));
                        }}
                      >
                        立即更新 Tracker 订阅
                      </AppButton>
                      {trackerMessage && <span className="field-hint">{trackerMessage}</span>}
                    </div>
                  </div>
                  <label className="field">
                    <span>Tracker 订阅定时刷新间隔（小时，0=仅手动）</span>
                    <input
                      className="input mono"
                      type="number"
                      min={0}
                      max={168}
                      value={draft.btTrackerRefreshHours ?? 24}
                      onChange={(event) => update('btTrackerRefreshHours', Number(event.target.value))}
                    />
                    <span className="field-hint">
                      独立定时器按此间隔强制刷新订阅并更新 aria2 的 BT tracker 列表，默认 24 小时。
                    </span>
                  </label>
                  <div className="grid-2">
                    <label className="field">
                      <span>默认做种比例（0=不限）</span>
                      <input
                        className="input mono"
                        type="number"
                        min={0}
                        max={100}
                        step={0.1}
                        value={draft.btSeedRatio ?? 0}
                        onChange={(event) => update('btSeedRatio', Number(event.target.value))}
                      />
                    </label>
                    <label className="field">
                      <span>默认做种时长（分钟，0=不限）</span>
                      <input
                        className="input mono"
                        type="number"
                        min={0}
                        max={10080}
                        value={draft.btSeedTimeMin ?? 0}
                        onChange={(event) => update('btSeedTimeMin', Number(event.target.value))}
                      />
                    </label>
                  </div>
                  <div className="grid-2">
                    <label className="field">
                      <span>BT 上传限速（bytes/s，0=不限）</span>
                      <input
                        className="input mono"
                        type="number"
                        min={0}
                        value={draft.btUploadLimitBps ?? 0}
                        onChange={(event) => update('btUploadLimitBps', Number(event.target.value))}
                      />
                    </label>
                    <label className="field">
                      <span>默认只下载种子内文件（如 1,3-5，留空=全部）</span>
                      <input
                        className="input mono"
                        value={draft.btSelectFiles || ''}
                        onChange={(event) => update('btSelectFiles', event.target.value)}
                        placeholder="1,3-5"
                        spellCheck={false}
                      />
                    </label>
                  </div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.useNativeHls}
                      onChange={(event) => update('useNativeHls', event.target.checked)}
                    />
                    <span>m3u8 优先内置 HLS</span>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.askVideoQuality}
                      onChange={(event) => update('askVideoQuality', event.target.checked)}
                    />
                    <span>添加平台视频时显示格式探测</span>
                  </label>
                  <div className="grid-2">
                    <label className="field">
                      <span>HuggingFace Cookie</span>
                      <input
                        className="input mono"
                        value={draft.hfCookie}
                        onChange={(event) => update('hfCookie', event.target.value)}
                        placeholder="仅 hf 域名"
                        spellCheck={false}
                      />
                    </label>
                    <label className="field">
                      <span>HuggingFace Token</span>
                      <input
                        className="input mono"
                        type="password"
                        value={draft.hfToken}
                        onChange={(event) => update('hfToken', event.target.value)}
                        placeholder="hf_…"
                        spellCheck={false}
                      />
                    </label>
                  </div>
                </section>
              </>
            )}

            {panel === 'system' && (
              <>
                <section className="group">
                  <div className="group-title">浏览器扩展与托管</div>
                  <div className={`hint${extensionConnected ? ' ok' : ''}`}>
                    {extensionConnected
                      ? `${t('扩展目录已就绪')}${extensionHint ? `: ${extensionHint}` : ''}`
                      : '未检测到扩展目录；托管需在 Chrome 加载扩展后才生效。'}
                  </div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.systemTakeoverEnabled}
                      onChange={(event) => update('systemTakeoverEnabled', event.target.checked)}
                    />
                    <span>
                      <strong>系统下载托管</strong>
                      <em>（浏览器下载默认走 LocalDM）</em>
                    </span>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.clipboardTakeoverEnabled}
                      disabled={!draft.systemTakeoverEnabled}
                      onChange={(event) =>
                        update('clipboardTakeoverEnabled', event.target.checked)
                      }
                    />
                    <span>监听剪贴板下载链接</span>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.takeoverEnabled}
                      onChange={(event) => update('takeoverEnabled', event.target.checked)}
                    />
                    <span>扩展本地接管</span>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.enableBrowserCapture}
                      onChange={(event) => update('enableBrowserCapture', event.target.checked)}
                    />
                    <span>启用浏览器 capture API</span>
                  </label>
                </section>

                <section className="group">
                  <div className="group-title">窗口与启动</div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.minimizeToTray}
                      onChange={(event) => update('minimizeToTray', event.target.checked)}
                    />
                    <span>关闭窗口时最小化到托盘</span>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.autoLaunch}
                      onChange={(event) => update('autoLaunch', event.target.checked)}
                    />
                    <span>开机自启并隐藏到托盘</span>
                  </label>
                  <div className="grid-2">
                    <label className="field">
                      <span>{t('全局快捷键：显示/隐藏窗口')}</span>
                      <input
                        className="input mono"
                        value={draft.hotkeyShowWindow || ''}
                        onChange={(event) => update('hotkeyShowWindow', event.target.value)}
                        placeholder="Ctrl+Alt+D"
                        spellCheck={false}
                      />
                    </label>
                    <label className="field">
                      <span>{t('全局快捷键：暂停/恢复全部')}</span>
                      <input
                        className="input mono"
                        value={draft.hotkeyPauseAll || ''}
                        onChange={(event) => update('hotkeyPauseAll', event.target.value)}
                        placeholder="Ctrl+Alt+P"
                        spellCheck={false}
                      />
                    </label>
                  </div>
                  <div className="field-hint">
                    {t('留空表示不注册；格式如 Ctrl+Shift+Space，保存后立即生效。')}
                  </div>
                </section>

                <section className="group">
                  <div className="group-title">本地 API</div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.requireApiToken}
                      onChange={(event) => update('requireApiToken', event.target.checked)}
                    />
                    <span>非 health 接口要求 Token</span>
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.apiReadOnly)}
                      onChange={(event) => update('apiReadOnly', event.target.checked)}
                    />
                    <span>{t('只读模式（拒绝 POST/PUT/DELETE 等所有写操作）')}</span>
                  </label>
                  <div className="dir-row" style={{ flexWrap: 'wrap' }}>
                    {onResetApiToken && (
                      <AppButton
                        variant="glass"
                        size="md"
                        icon={<Icon name="refresh" size={14} />}
                        onClick={() => {
                          if (!window.confirm(t('重置后旧 Token 立即失效，需要更新扩展与外部脚本。继续？'))) return;
                          void onResetApiToken()
                            .then((token) => {
                              setApiTokenValue(token);
                              setMessage(t('API Token 已重置'));
                            })
                            .catch((err: unknown) =>
                              setMessage(err instanceof Error ? err.message : String(err)),
                            );
                        }}
                      >
                        {t('重置 API Token')}
                      </AppButton>
                    )}
                    {apiTokenValue && (
                      <span className="field-hint mono" style={{ wordBreak: 'break-all' }}>
                        {t('新 Token')}：{apiTokenValue}
                      </span>
                    )}
                  </div>
                  <div className="field">
                    <span>{t('最近访问审计（最多 50 条）')}</span>
                    {auditEntries === null ? (
                      <span className="field-hint">{t('加载中…')}</span>
                    ) : auditEntries.length === 0 ? (
                      <span className="field-hint">{t('暂无记录')}</span>
                    ) : (
                      <div className="audit-list mono">
                        {auditEntries.slice(0, 50).map((entry, index) => (
                          <div key={`${entry.ts}-${index}`}>
                            {new Date(entry.ts).toLocaleString()} · {entry.method} {entry.path} · {entry.status}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <label className="field">
                    <span>API 端口（重启生效）</span>
                    <input
                      className="input mono"
                      type="number"
                      min={1024}
                      max={65535}
                      value={draft.apiPort}
                      onChange={(event) => update('apiPort', Number(event.target.value))}
                    />
                  </label>
                </section>

                <section className="group">
                  <div className="group-title">{t('工作流与局域网远程访问')}</div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.workflowsEnabled !== false}
                      onChange={(event) => update('workflowsEnabled', event.target.checked)}
                    />
                    <span>
                      {t('启用自动化工作流引擎')}
                      <em>{t('（监听任务完成/失败事件，每 15 秒检查定时与文件夹触发；工作流在侧栏「自动化工作流」中管理）')}</em>
                    </span>
                  </label>
                  <label className="field">
                    <span>{t('工作流 run_command 命令白名单（每行一个可执行文件的绝对路径）')}</span>
                    <textarea
                      className="input mono"
                      rows={2}
                      value={draft.workflowCommandWhitelist || ''}
                      onChange={(event) => update('workflowCommandWhitelist', event.target.value)}
                      placeholder={'C:\\Windows\\System32\\notepad.exe'}
                    />
                  </label>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.remoteAccessEnabled)}
                      onChange={(event) => update('remoteAccessEnabled', event.target.checked)}
                    />
                    <span>
                      {t('开启局域网远程访问与手机扫码配对')}
                      <em>{t('（独立端口仅监听局域网；保存后立即生效。二维码与令牌在侧栏「手机扫码配对」中生成）')}</em>
                    </span>
                  </label>
                  <div className="grid-2">
                    <label className="field">
                      <span>{t('远程访问端口（1024–65535）')}</span>
                      <input
                        className="input mono"
                        type="number"
                        min={1024}
                        max={65535}
                        value={draft.remoteAccessPort ?? 37281}
                        onChange={(event) => update('remoteAccessPort', Number(event.target.value))}
                      />
                    </label>
                    <label className="check" style={{ alignSelf: 'end', marginBottom: 8 }}>
                      <input
                        type="checkbox"
                        checked={Boolean(draft.remoteAccessAllowPublic)}
                        onChange={(event) => update('remoteAccessAllowPublic', event.target.checked)}
                      />
                      <span>{t('允许公网来源访问（默认只允许私网/回环地址，开启前请确认网络环境）')}</span>
                    </label>
                  </div>
                </section>

                <section className="group">
                  <div className="group-title">自动化：Webhook 与插件</div>
                  <label className="field">
                    <span>Webhook 地址（http/https，留空关闭）</span>
                    <input
                      className="input mono"
                      value={draft.webhookUrl || ''}
                      onChange={(event) => update('webhookUrl', event.target.value)}
                      placeholder="https://hooks.example.com/localdm"
                      spellCheck={false}
                    />
                  </label>
                  <div className="grid-2">
                    <label className="field">
                      <span>签名密钥（HMAC-SHA256，可选）</span>
                      <input
                        className="input mono"
                        type="password"
                        value={draft.webhookSecret || ''}
                        onChange={(event) => update('webhookSecret', event.target.value)}
                        placeholder="留空则不签名"
                        autoComplete="off"
                      />
                      <span className="field-hint">
                        签名头 X-LocalDM-Signature = sha256=HMAC(secret, timestamp + "." + body)。
                      </span>
                    </label>
                    <label className="field">
                      <span>触发事件（逗号分隔）</span>
                      <input
                        className="input mono"
                        value={draft.webhookEvents || 'completed,failed'}
                        onChange={(event) => update('webhookEvents', event.target.value)}
                        placeholder="completed,failed,paused,cancelled,added"
                        spellCheck={false}
                      />
                    </label>
                  </div>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={draft.pluginsEnabled !== false}
                      onChange={(event) => update('pluginsEnabled', event.target.checked)}
                    />
                    <span>启用本地沙箱插件（保存设置后生效）</span>
                  </label>
                  <div className="field-hint">
                    插件目录位于应用数据目录的 plugins 子目录。API v1 插件在受限 vm 上下文运行；API v2 插件在独立 worker 线程运行（32MB 堆、3 秒超时强制终止），并按 manifest.permissions 授予 task:read / notify / copyTo / moveTo 权限。
                  </div>

                  <div className="field">
                    <div className="dir-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>Webhook 投递历史（持久化 Outbox · 指数退避重试）</span>
                      <AppButton variant="glass" size="sm" icon={<Icon name="refresh" size={13} />} onClick={reloadWebhookDeliveries}>
                        刷新
                      </AppButton>
                    </div>
                    {automationMessage && <span className="field-hint">{automationMessage}</span>}
                    {webhookDeliveries === null ? (
                      <span className="field-hint">加载中…</span>
                    ) : webhookDeliveries.length === 0 ? (
                      <span className="field-hint">暂无投递记录。保存 Webhook 地址并触发任务事件后，这里会记录每次投递与重试。</span>
                    ) : (
                      <div className="audit-list" style={{ maxHeight: 180, overflowY: 'auto' }}>
                        {webhookDeliveries.slice(0, 30).map((row) => (
                          <div key={row.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '4px 0' }}>
                            <span className="mono" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              [{row.event}] {row.filename || row.taskId} · {row.status} · {row.attempts}/{row.maxAttempts}
                              {row.lastStatusCode ? ` · HTTP ${row.lastStatusCode}` : ''}
                              {row.lastError ? ` · ${row.lastError}` : ''}
                            </span>
                            <AppButton
                              variant="glass"
                              size="sm"
                              disabled={automationBusy === row.id}
                              onClick={() => {
                                if (!window.localdm?.replayWebhookDelivery) return;
                                setAutomationBusy(row.id);
                                setAutomationMessage(null);
                                window.localdm
                                  .replayWebhookDelivery(row.id)
                                  .then(() => {
                                    setAutomationMessage('已重新入队，稍后自动刷新状态');
                                    setTimeout(reloadWebhookDeliveries, 1200);
                                  })
                                  .catch((err: unknown) => setAutomationMessage(err instanceof Error ? err.message : String(err)))
                                  .finally(() => setAutomationBusy(null));
                              }}
                            >
                              重放
                            </AppButton>
                            <AppButton
                              variant="glass"
                              size="sm"
                              onClick={() => {
                                if (!window.localdm?.removeWebhookDelivery) return;
                                void window.localdm.removeWebhookDelivery(row.id).then(reloadWebhookDeliveries);
                              }}
                            >
                              删除
                            </AppButton>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="field">
                    <div className="dir-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>插件管理（{pluginList?.length ?? 0}）</span>
                      <div className="dir-row">
                        <AppButton
                          variant="glass"
                          size="sm"
                          icon={<Icon name="refresh" size={13} />}
                          onClick={() => {
                            if (!window.localdm?.reloadPlugins) return;
                            void window.localdm.reloadPlugins().then(setPluginList);
                          }}
                        >
                          重载
                        </AppButton>
                        <AppButton
                          variant="glass"
                          size="sm"
                          icon={<Icon name="folderOpen" size={13} />}
                          onClick={() => void window.localdm?.openPluginsDir?.()}
                        >
                          打开插件目录
                        </AppButton>
                      </div>
                    </div>
                    {pluginList === null ? (
                      <span className="field-hint">加载中…</span>
                    ) : pluginList.length === 0 ? (
                      <span className="field-hint">未安装插件。在 plugins 目录按 README 示例放入 manifest.json 与入口脚本即可。</span>
                    ) : (
                      <div className="audit-list" style={{ maxHeight: 200, overflowY: 'auto' }}>
                        {pluginList.map((plugin) => (
                          <div key={plugin.id} style={{ padding: '6px 0', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <label className="check" style={{ flex: 1, margin: 0 }}>
                                <input
                                  type="checkbox"
                                  checked={plugin.enabled}
                                  disabled={Boolean(plugin.error) || automationBusy === `plugin:${plugin.id}`}
                                  onChange={(event) => {
                                    if (!window.localdm?.setPluginEnabled) return;
                                    setAutomationBusy(`plugin:${plugin.id}`);
                                    void window.localdm
                                      .setPluginEnabled(plugin.id, event.target.checked)
                                      .then((rows) => setPluginList(rows))
                                      .catch((err: unknown) => setAutomationMessage(err instanceof Error ? err.message : String(err)))
                                      .finally(() => setAutomationBusy(null));
                                  }}
                                />
                                <span>
                                  <strong>{plugin.name}</strong> v{plugin.version} · API v{plugin.apiVersion ?? 1}
                                  {plugin.permissions?.length ? ` · ${plugin.permissions.join(', ')}` : ''}
                                </span>
                              </label>
                              <span className="field-hint" style={{ margin: 0 }}>
                                签名 {plugin.signatureStatus === 'valid' ? '有效' : plugin.signatureStatus === 'invalid' ? '无效' : plugin.signatureStatus === 'untrusted' ? '未受信任' : '未签名'} · 运行 {plugin.runCount ?? 0} · 失败 {plugin.failureCount ?? 0}
                              </span>
                            </div>
                            {(plugin.error || plugin.lastError) && (
                              <div className="field-hint" style={{ color: 'var(--danger, #f87171)' }}>
                                {plugin.error || plugin.lastError}
                              </div>
                            )}
                            {plugin.logs?.length ? (
                              <div className="mono" style={{ fontSize: 11, opacity: 0.7, whiteSpace: 'pre-wrap' }}>
                                {plugin.logs.slice(-3).join('\n')}
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <label className="check">
                    <input
                      type="checkbox"
                      checked={Boolean(draft.pluginsRequireSignature)}
                      onChange={(event) => update('pluginsRequireSignature', event.target.checked)}
                    />
                    <span>
                      要求所有插件必须通过签名校验才允许加载
                      <em>（启用后，未签名或公钥不受信任的插件会被拒绝并记入审计日志；签名无效的插件始终拒绝）</em>
                    </span>
                  </label>
                  <label className="field">
                    <span>受信任的插件公钥指纹（每行一个，SHA-256 SPKI 十六进制或 Base64；详见插件目录说明）</span>
                    <textarea
                      className="input mono"
                      rows={2}
                      value={draft.pluginsTrustedKeys || ''}
                      onChange={(event) => update('pluginsTrustedKeys', event.target.value)}
                      placeholder="每行一个公钥指纹"
                    />
                  </label>
                  <div className="field">
                    <div className="dir-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>插件加载与调用审计日志</span>
                      <AppButton variant="glass" size="sm" icon={<Icon name="refresh" size={13} />} onClick={reloadPluginAudit}>
                        刷新审计
                      </AppButton>
                    </div>
                    {pluginAudit === null ? (
                      <span className="field-hint">点击「刷新审计」查看最近的加载、启用、停用、调用与签名拦截记录。</span>
                    ) : pluginAudit.length === 0 ? (
                      <span className="field-hint">暂无审计记录。</span>
                    ) : (
                      <div className="audit-list" style={{ maxHeight: 160, overflowY: 'auto' }}>
                        {pluginAudit.map((entry, index) => (
                          <div key={`${entry.ts}-${index}`} className="mono" style={{ fontSize: 11, padding: '2px 0' }}>
                            {new Date(entry.ts).toLocaleString()} · [{entry.action}] {entry.pluginId}
                            {entry.detail ? ` · ${entry.detail}` : ''}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </section>

                <section className="group">
                  <div className="group-title">{t('配置与诊断')}</div>
                  <div className="hint">
                    {t('导出的配置文件不包含代理密码与 Token；诊断包会脱敏设置并附带最近日志与工具版本。')}
                  </div>
                  <div className="settings-action-grid">
                    {onExportSettings && (
                      <AppButton
                        variant="glass"
                        size="sm"
                        icon={<Icon name="download" size={13} />}
                        onClick={() => {
                          void onExportSettings().then((p) => setMessage(p ? `${t('已导出')}：${p}` : t('已取消')));
                        }}
                      >
                        {t('导出配置')}
                      </AppButton>
                    )}
                    {onImportSettings && (
                      <AppButton
                        variant="glass"
                        size="sm"
                        icon={<Icon name="folderOpen" size={13} />}
                        onClick={() => {
                          void onImportSettings()
                            .then((next) => {
                              if (!next) return;
                              setDraft((prev) => ({ ...prev, ...next }));
                              onSettingsReplaced?.(next);
                              setMessage(t('已导入并生效'));
                            })
                            .catch((err: unknown) =>
                              setMessage(err instanceof Error ? err.message : String(err)),
                            );
                        }}
                      >
                        {t('导入配置')}
                      </AppButton>
                    )}
                    {onResetSettings && (
                      <AppButton
                        variant="glass"
                        size="sm"
                        icon={<Icon name="refresh" size={13} />}
                        onClick={() => {
                          if (!window.confirm(t('确定恢复默认设置吗？下载目录会保留。'))) return;
                          void onResetSettings().then((next) => {
                            if (!next) return;
                            setDraft((prev) => ({ ...prev, ...next }));
                            onSettingsReplaced?.(next);
                            setMessage(t('已恢复默认设置'));
                          });
                        }}
                      >
                        {t('恢复默认')}
                      </AppButton>
                    )}
                    {onExportTasks && (
                      <AppButton
                        variant="glass"
                        size="sm"
                        icon={<Icon name="download" size={13} />}
                        onClick={() => {
                          void onExportTasks()
                            .then((p) => setMessage(p ? `${t('任务记录已导出')}：${p}` : t('已取消')))
                            .catch((err: unknown) =>
                              setMessage(err instanceof Error ? err.message : String(err)),
                            );
                        }}
                      >
                        {t('导出任务记录')}
                      </AppButton>
                    )}
                    {onImportTasks && (
                      <AppButton
                        variant="glass"
                        size="sm"
                        icon={<Icon name="folderOpen" size={13} />}
                        onClick={() => {
                          void onImportTasks()
                            .then((res) => {
                              if (!res) return;
                              onSettingsReplaced?.(settings);
                              setMessage(
                                `${t('已导入')} ${res.imported} / ${res.total}${res.skipped ? ` · ${t('跳过')} ${res.skipped}` : ''}${res.remapped ? ` · ${t('目录重映射')} ${res.remapped}` : ''}`,
                              );
                            })
                            .catch((err: unknown) =>
                              setMessage(err instanceof Error ? err.message : String(err)),
                            );
                        }}
                      >
                        {t('导入任务记录')}
                      </AppButton>
                    )}
                    {onExportDiagnostics && (
                      <AppButton
                        variant="glass"
                        size="sm"
                        icon={<Icon name="download" size={13} />}
                        onClick={() => {
                          void onExportDiagnostics()
                            .then((p) => setMessage(p ? `${t('诊断包已保存')}：${p}` : t('已取消')))
                            .catch((err: unknown) =>
                              setMessage(err instanceof Error ? err.message : String(err)),
                            );
                        }}
                      >
                        {t('导出诊断包')}
                      </AppButton>
                    )}
                  </div>
                </section>
              </>
            )}
          </div>
        </div>
    </DialogShell>
  );
}

function ToolsManager({ onInstalled }: { onInstalled: (kind: ToolKind, path: string) => void }) {
  const [tools, setTools] = useState<ToolInfo[] | null>(null);
  const [busy, setBusy] = useState<ToolKind | null>(null);
  const [progress, setProgress] = useState<ToolProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = async () => {
    const bridge = window.localdm;
    if (!bridge) return;
    try {
      setTools(await bridge.checkTools());
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    void refresh();
    const bridge = window.localdm;
    if (!bridge) return undefined;
    return bridge.onToolsProgress((next) => setProgress(next));
  }, []);

  const install = async (kind: ToolKind) => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    setBusy(kind);
    setError(null);
    setProgress({ kind, phase: 'download', percent: 0, message: '准备下载…' });
    try {
      const list = await bridge.installTool(kind);
      setTools(list);
      const info = list.find((item) => item.kind === kind);
      if (info?.exists) onInstalled(kind, info.path);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const sourceLabel = (tool: ToolInfo): string => {
    if (!tool.exists) return '未找到';
    if (tool.error) return tool.error;
    if (tool.source === 'bundled') return '内置';
    if (tool.source === 'managed') return '已下载到用户目录';
    return '自定义路径';
  };

  return (
    <section className="group">
      <div className="group-title">外部工具（一键检测 / 下载 / 更新）</div>
      <div className="hint">
        yt-dlp 用于平台视频，ffmpeg 用于合并音视频，aria2c 用于 BT 和磁力链接。下载安装到用户数据目录
        的 bin 文件夹，安装后会自动写入路径并立即生效。下载走应用当前代理设置。
      </div>
      {error && <div className="tool-error">{error}</div>}
      {!tools && !error && <div className="hint">正在检测已安装的工具…</div>}
      {tools?.map((tool) => {
        const active = busy === tool.kind;
        const activeProgress = active && progress && progress.kind === tool.kind ? progress : null;
        return (
          <div className="tool-row" key={tool.kind}>
            <div className="tool-main">
              <div className="tool-name">
                {tool.label}
                <span className="tool-status" data-ok={tool.exists && tool.version ? 'true' : 'false'}>
                  {tool.exists
                    ? tool.version
                      ? `${sourceLabel(tool)} · ${tool.version}`
                      : sourceLabel(tool)
                    : '未找到'}
                </span>
              </div>
              <div className="tool-path mono" title={tool.path}>
                {tool.path}
              </div>
              {activeProgress && (
                <div className="tool-progress">
                  <div className="progress-track tool-progress-track">
                    <div
                      className="progress-fill"
                      data-active={activeProgress.phase === 'download' ? 'true' : 'false'}
                      style={
                        {
                          '--progress': Math.max(0, Math.min(1, (activeProgress.percent ?? 0) / 100)),
                        } as CSSProperties
                      }
                    />
                  </div>
                  <span className="tool-progress-text">
                    {activeProgress.phase === 'download'
                      ? `${t('下载中')} ${activeProgress.percent ?? 0}%`
                      : activeProgress.message || '处理中…'}
                  </span>
                </div>
              )}
            </div>
            <AppButton
              variant={tool.exists ? 'glass' : 'primary'}
              size="sm"
              icon={<Icon name={tool.exists ? 'refresh' : 'download'} size={13} />}
              loading={active}
              disabled={busy !== null}
              onClick={() => void install(tool.kind)}
            >
              {active ? '处理中…' : tool.exists ? '更新 / 重装' : '下载安装'}
            </AppButton>
          </div>
        );
      })}
    </section>
  );
}
