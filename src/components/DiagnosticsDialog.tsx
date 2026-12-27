import { useCallback, useEffect, useState } from 'react';
import type { DiagnosticsReport } from '@shared/diagnostics';
import { t } from '../i18n';
import { DialogShell } from './ui/DialogShell';
import { AppButton } from './ui/AppButton';
import { Icon } from './ui/Icon';

interface Props {
  onClose: () => void;
  onOpenSettings?: () => void;
  onOpenDownloadDir?: () => void;
  onShowNotice?: (text: string, error?: boolean) => void;
}

const STATUS_META: Record<string, { label: string; tone: string }> = {
  ok: { label: '正常', tone: 'is-ok' },
  warn: { label: '注意', tone: 'is-warn' },
  error: { label: '异常', tone: 'is-error' },
};

export function DiagnosticsDialog({ onClose, onOpenSettings, onOpenDownloadDir, onShowNotice }: Props) {
  const [report, setReport] = useState<DiagnosticsReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const run = useCallback(async (): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge) {
      setMessage(t('桌面桥未就绪'));
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const next = await bridge.runDiagnostics();
      setReport(next);
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void run();
  }, [run]);

  const exportBundle = async (): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || exporting) return;
    setExporting(true);
    setMessage(null);
    try {
      const filePath = await bridge.exportDiagnostics();
      if (filePath) {
        setMessage(`${t('诊断包已导出')}：${filePath}`);
        onShowNotice?.(t('诊断包已导出'));
      }
    } catch (error: unknown) {
      const text = error instanceof Error ? error.message : String(error);
      setMessage(text);
      onShowNotice?.(text, true);
    } finally {
      setExporting(false);
    }
  };

  const summary = report?.summary;

  return (
    <DialogShell
      title={t('下载诊断中心')}
      subtitle={t('只读检查外部工具、下载目录、代理、本地 API 与 BT 端口；不会改动系统配置。')}
      icon={<Icon name="sparkles" size={18} />}
      width={720}
      maxHeight="min(88vh, 760px)"
      onClose={onClose}
      busy={busy || exporting}
      footer={
        <>
          <AppButton variant="glass" size="md" onClick={onClose} disabled={busy || exporting}>
            {t('关闭')}
          </AppButton>
          <AppButton
            variant="glass"
            size="md"
            icon={<Icon name="download" size={14} />}
            loading={exporting}
            disabled={busy || exporting}
            onClick={() => void exportBundle()}
          >
            {t('导出诊断包')}
          </AppButton>
          <AppButton
            variant="primary"
            size="md"
            icon={<Icon name="search" size={14} />}
            loading={busy}
            disabled={busy || exporting}
            onClick={() => void run()}
          >
            {t('重新检测')}
          </AppButton>
        </>
      }
    >
      <div className="diag-panel">
        <div className="diag-summary ldm-card">
          {summary ? (
            <>
              <span className="diag-badge is-ok">
                {t('正常')} {summary.ok}
              </span>
              <span className="diag-badge is-warn">
                {t('注意')} {summary.warn}
              </span>
              <span className="diag-badge is-error">
                {t('异常')} {summary.error}
              </span>
              <span className="diag-meta mono">
                v{report?.appVersion} · {report?.platform}
              </span>
            </>
          ) : (
            <span className="diag-meta">{busy ? t('正在检测环境…') : t('尚未检测')}</span>
          )}
          <span className="diag-actions">
            {onOpenDownloadDir && (
              <AppButton variant="quiet" size="sm" onClick={onOpenDownloadDir}>
                {t('打开下载目录')}
              </AppButton>
            )}
            {onOpenSettings && (
              <AppButton variant="quiet" size="sm" onClick={onOpenSettings}>
                {t('打开设置')}
              </AppButton>
            )}
          </span>
        </div>

        {message && <div className="diag-message">{message}</div>}

        <div className="diag-checks">
          {(report?.checks || []).map((check) => {
            const meta = STATUS_META[check.status] || STATUS_META.warn;
            return (
              <div key={check.id} className={`diag-check ldm-card ${meta.tone}`}>
                <span className="diag-check-dot" aria-hidden="true" />
                <div className="diag-check-main">
                  <div className="diag-check-head">
                    <span className="diag-check-label">{t(check.label)}</span>
                    <span className={`diag-badge ${meta.tone}`}>{t(meta.label)}</span>
                  </div>
                  <div className="diag-check-detail">{check.detail}</div>
                  {check.hint && <div className="diag-check-hint">{check.hint}</div>}
                </div>
              </div>
            );
          })}
          {!report && busy && <div className="diag-loading">{t('正在检测环境…')}</div>}
        </div>

        <p className="diag-tip">
          {t('诊断包会收集日志、脱敏设置、环境自检结果、工作流配置、远程访问状态（不含任何令牌）与失败任务的诊断结论，不会包含代理密码或 API 令牌。')}
        </p>
      </div>
    </DialogShell>
  );
}