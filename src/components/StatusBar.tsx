import { formatBytes, formatSpeed } from '../utils/format';
import { DOWNLOAD_MODE_LABELS } from '@shared/types';
import type { TrafficSnapshot } from '@shared/ipc';
import { t } from '../i18n';
import type { DownloadMode } from '@shared/types';

export type ExtensionStatus = 'unknown' | 'checking' | 'ok' | 'down';

interface Props {
  taskCount: number;
  totalSpeed: number;
  downloadDir: string;
  downloadMode?: DownloadMode;
  extensionStatus?: ExtensionStatus;
  traffic?: TrafficSnapshot | null;
  onOpenAbout?: () => void;
}

const EXT_LABEL: Record<ExtensionStatus, string> = {
  unknown: '扩展：检测中',
  checking: '扩展：检测中',
  ok: '扩展：已连接',
  down: '扩展：未连接',
};

export function StatusBar({
  taskCount,
  totalSpeed,
  downloadDir,
  downloadMode = 'balanced',
  extensionStatus = 'unknown',
  traffic,
  onOpenAbout,
}: Props) {
  const modeLabel = DOWNLOAD_MODE_LABELS[downloadMode] || DOWNLOAD_MODE_LABELS.balanced;
  return (
    <footer className="statusbar glass-chrome">
      <div className="status-summary">
        <span>
          {t('个任务 · 总速度')} {taskCount}{' '}
          <span className="mono status-speed">{formatSpeed(totalSpeed)}</span>
          {' '}· {t('模式')} <strong className="mode-tag">{t(modeLabel)}</strong>
        </span>
        {traffic && (
          <span className="status-traffic">
            {t('今日')} <span className="mono">{formatBytes(traffic.todayBytes)}</span>
            {' '}/ {t('累计')} <span className="mono">{formatBytes(traffic.totalBytes)}</span>
          </span>
        )}
      </div>
      <div className="status-right">
        <button
          type="button"
          className={`ext-pill ext-${extensionStatus}`}
          title={extensionStatus === 'down' ? t('点击查看如何加载扩展') : t('浏览器扩展连通状态')}
          onClick={() => {
            if (extensionStatus === 'down') onOpenAbout?.();
          }}
        >
          <span className="ext-dot" aria-hidden="true" />
          {t(EXT_LABEL[extensionStatus])}
        </button>
        <span className="dir mono" title={downloadDir}>
          {downloadDir}
        </span>
      </div>
    </footer>
  );
}