import { useEffect, useState, type CSSProperties } from 'react';
import type { DownloadTask, MediaQuality } from '@shared/types';
import { MEDIA_QUALITY_LABELS, STATUS_LABELS, TASK_PRIORITY_LABELS } from '@shared/types';
import type { ChecksumStatus } from '@shared/types';
import type { TrafficSample } from '@shared/ipc';
import { friendlyTaskError, taskLogHint } from '@shared/errorMessages';
import { diagnoseTaskFailure, type DiagnosticActionId } from '@shared/diagnostics';
import { SegmentedControl } from 'glisse';
import { formatBytes, formatEta, formatSpeed, percent } from '../utils/format';
import { t } from '../i18n';
import { DialogShell } from './ui/DialogShell';
import { AppButton } from './ui/AppButton';
import { Icon } from './ui/Icon';

interface Props {
  task: DownloadTask;
  onClose: () => void;
  onPause: () => void;
  onCancel: () => void;
  onResume?: (task: DownloadTask) => void;
  onRetryNow?: (taskId: string) => Promise<unknown> | void;
  onSetSpeedLimit?: (taskId: string, limitBps: number) => Promise<unknown> | void;
  onSetMediaQuality?: (taskId: string, quality: MediaQuality) => Promise<unknown> | void;
  onOpenFile?: (task: DownloadTask) => void;
  onOpenFolder?: (task: DownloadTask) => void;
  onCopyError?: (text: string) => void;
  onCopyText?: (text: string) => void;
  onOpenTaskLog?: (task: DownloadTask) => void;
  /** Whether the app currently has an HTTP proxy configured (used for diagnosis). */
  proxyConfigured?: boolean;
  onRepairTask?: (taskId: string, action: 'retry' | 'retry_no_proxy' | 'switch_mirror') => Promise<unknown> | void;
  onNavigateDiagnostic?: (action: DiagnosticActionId) => void;
  onCancelPostProcess?: (taskId: string) => Promise<unknown> | void;
  onRetryPostProcess?: (taskId: string) => Promise<unknown> | void;
  /** Recent speed samples for this task (oldest → newest). */
  speedSamples?: TrafficSample[];
}

type Tab = 'status' | 'limit' | 'complete';

function checksumLabel(status: ChecksumStatus | undefined): string {
  switch (status) {
    case 'pending':
      return '校验中…';
    case 'passed':
      return '✓ 校验通过';
    case 'mismatch':
      return '✗ 校验不匹配';
    case 'error':
      return '校验计算出错';
    default:
      return '';
  }
}

export function TaskDetailDialog({
  task,
  onClose,
  onPause,
  onCancel,
  onResume,
  onRetryNow,
  onSetSpeedLimit,
  onSetMediaQuality,
  onOpenFile,
  onOpenFolder,
  onCopyError,
  onCopyText,
  onOpenTaskLog,
  proxyConfigured = false,
  onRepairTask,
  onNavigateDiagnostic,
  onCancelPostProcess,
  onRetryPostProcess,
  speedSamples = [],
}: Props) {
  const [tab, setTab] = useState<Tab>('status');
  const [limitDraft, setLimitDraft] = useState(String(task.speedLimitBps ?? 0));
  const [limitMsg, setLimitMsg] = useState<string | null>(null);
  const [limitSaving, setLimitSaving] = useState(false);
  const [qualityDraft, setQualityDraft] = useState<MediaQuality>(task.mediaQuality || 'best');
  const [qualityMsg, setQualityMsg] = useState<string | null>(null);
  const isMedia =
    task.mediaKind === 'video-platform' ||
    task.mediaKind === 'sniffed-media' ||
    task.mediaKind === 'torrent' ||
    task.mediaKind === 'magnet' ||
    /\.(m3u8|mpd)(\?|$)/i.test(task.url);
  const pct = percent(task.doneBytes, task.totalBytes, task.status);
  const diagnosis = diagnoseTaskFailure(task, { proxyConfigured });
  const runningPostStep = task.postProcessSteps?.find((step) => step.status === 'running');
  const failedPostStep = task.postProcessSteps?.find((step) => step.status === 'error' || step.status === 'cancelled');

  useEffect(() => {
    setLimitDraft(String(task.speedLimitBps ?? 0));
  }, [task.speedLimitBps, task.id]);

  useEffect(() => {
    setQualityDraft(task.mediaQuality || 'best');
  }, [task.mediaQuality, task.id]);
  let host = '';
  try {
    host = new URL(task.url).host;
  } catch {
    host = task.url;
  }

  return (
    <DialogShell
      title={`LocalDM · (${host})`}
      subtitle={task.filename}
      icon={<Icon name="download" size={18} />}
      headerExtra={<span className="task-head-pct mono">{pct.toFixed(0)}%</span>}
      width={720}
      maxHeight="min(88vh, 780px)"
      onClose={onClose}
      ariaLabel={`LocalDM 任务详情 ${task.filename}`}
      footer={
        <>
          <AppButton variant="glass" size="md" icon={<Icon name="pause" size={14} />} onClick={onPause}>
            暂停
          </AppButton>
          <AppButton variant="glass" size="md" icon={<Icon name="close" size={14} />} onClick={onCancel}>
            取消
          </AppButton>
        </>
      }
    >
      <div className="task-url mono" title={task.url}>{task.url}</div>
      {(task.activeSourceUrl && task.activeSourceUrl !== task.url) || (task.sourceSwitchCount || 0) > 0 ? (
        <div className="hash-box" style={{ marginTop: 8 }}>
          <div className="hash-head">
            <span className="k">下载源与自动切换记录</span>
            <span className="hash-state">切换 {task.sourceSwitchCount || 0} 次</span>
          </div>
          <div className="hash-val mono" style={{ wordBreak: 'break-all' }}>
            当前源：{task.activeSourceUrl || task.url}
          </div>
          {(task.sourceHistory || []).slice(-5).reverse().map((item, index) => (
            <div key={`${item.at}-${index}`} className="hash-expect" style={{ wordBreak: 'break-all' }}>
              <span>
                {new Date(item.at).toLocaleString()} · {item.reason} · {item.from} → {item.to}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      <SegmentedControl
        className="task-tabs"
        items={[
          { value: 'status', label: '下载状态' },
          { value: 'limit', label: '速度限制' },
          { value: 'complete', label: '下载完成选项' },
        ]}
        value={tab}
        onValueChange={(value) => setTab(value as Tab)}
        size="md"
        aria-label="任务详情分栏"
      />

      <div className="task-detail">
        {tab === 'status' && (
          <div className="panel">
            <div className="field">
              <span className="k">任务类型</span>
              <span className="v">
                {task.mediaKind === 'video-platform'
                  ? '平台视频（yt-dlp）'
                  : task.mediaKind === 'sniffed-media'
                    ? '嗅探媒体（yt-dlp/Range）'
                    : task.mediaKind === 'magnet'
                      ? '磁力链接（BT/aria2c）'
                      : task.mediaKind === 'torrent'
                        ? '种子任务（BT/aria2c）'
                        : 'HTTP 直链（Range）'}
              </span>
            </div>
            <div className="field">
              <span className="k">下载状态</span>
              <span className="v tint">{STATUS_LABELS[task.status]}</span>
              {task.effectiveConnections && task.effectiveConnections > 0 ? (
                <span className="v mono" style={{ marginLeft: 8 }}>
                  有效连接 {task.effectiveConnections}
                </span>
              ) : null}
            </div>
            {task.error || task.status === 'failed' ? (
              <div className="err-box">
                <div className="err-title">
                  {diagnosis ? `${t('诊断')}：${t(diagnosis.title)}` : t('提示')}
                </div>
                <div className="err-msg">{diagnosis ? t(diagnosis.reason) : friendlyTaskError(task.error)}</div>
                {diagnosis && task.error && (
                  <div className="hint">{friendlyTaskError(task.error)}</div>
                )}
                <div className="hint">
                  {onOpenTaskLog ? (
                    <button type="button" className="log-link" onClick={() => onOpenTaskLog(task)}>
                      查看任务日志
                    </button>
                  ) : (
                    <span className="mono">{taskLogHint(task.id)}</span>
                  )}
                </div>
                {task.error && (
                  <div className="hint mono raw" title={task.error}>
                    原始：{task.error}
                  </div>
                )}
                <div className="err-actions">
                  {diagnosis?.actions.map((action) => {
                    if (action.kind === 'auto') {
                      if (!onRepairTask) return null;
                      return (
                        <AppButton
                          key={action.id}
                          variant={action.id === diagnosis.actions.find((a) => a.kind === 'auto')?.id ? 'primary' : 'glass'}
                          size="md"
                          icon={<Icon name={action.id === 'switch_mirror' ? 'duplicate' : 'refresh'} size={14} />}
                          onClick={() => void onRepairTask(task.id, action.id as 'retry' | 'retry_no_proxy' | 'switch_mirror')}
                        >
                          {t(action.label)}
                        </AppButton>
                      );
                    }
                    if (!onNavigateDiagnostic) return null;
                    return (
                      <AppButton
                        key={action.id}
                        variant="glass"
                        size="md"
                        icon={<Icon name={action.id === 'open_download_dir' ? 'folderOpen' : 'settings'} size={14} />}
                        onClick={() => onNavigateDiagnostic(action.id)}
                      >
                        {t(action.label)}
                      </AppButton>
                    );
                  })}
                  {!diagnosis && onRetryNow && (
                    <AppButton
                      variant="primary"
                      size="md"
                      icon={<Icon name="refresh" size={14} />}
                      onClick={() => void onRetryNow(task.id)}
                    >
                      {t('立即重试')}
                    </AppButton>
                  )}
                  {!diagnosis && onResume && !onRetryNow && (
                    <AppButton
                      variant="primary"
                      size="md"
                      icon={<Icon name="play" size={14} />}
                      onClick={() => onResume(task)}
                    >
                      重试
                    </AppButton>
                  )}
                  {onOpenFolder && (
                    <AppButton
                      variant="glass"
                      size="md"
                      icon={<Icon name="folderOpen" size={14} />}
                      onClick={() => onOpenFolder(task)}
                    >
                      打开所在文件夹
                    </AppButton>
                  )}
                  {onCopyError && task.error && (
                    <AppButton
                      variant="glass"
                      size="md"
                      icon={<Icon name="copy" size={14} />}
                      onClick={() =>
                        onCopyError(
                          `${diagnosis ? `${diagnosis.title}：${diagnosis.reason}\n` : ''}${friendlyTaskError(task.error)}\n${task.error}\n${taskLogHint(task.id)}`,
                        )
                      }
                    >
                      复制错误信息
                    </AppButton>
                  )}
                </div>
              </div>
            ) : null}
            {runningPostStep && (
              <div className="post-progress-wrap post-progress-status">
                <span className="hint">
                  后处理：{t(runningPostStep.detail)} {Math.round(runningPostStep.percent ?? 0)}%
                </span>
                <div className="post-progress-track">
                  <div
                    className="post-progress-fill"
                    style={{ width: `${Math.max(0, Math.min(100, runningPostStep.percent ?? 0))}%` }}
                  />
                </div>
                {onCancelPostProcess && (
                  <AppButton variant="quiet" size="sm" tone="danger" onClick={() => void onCancelPostProcess(task.id)}>
                    取消
                  </AppButton>
                )}
              </div>
            )}
            {speedSamples.length > 1 && (
              <div className="speed-chart">
                <div className="k">
                  {t('速度曲线（最近')} {speedSamples.length} {t('个采样点）')}
                </div>
                <svg viewBox="0 0 300 56" preserveAspectRatio="none" role="img" aria-label={t('下载速度曲线')}>
                  {(() => {
                    const max = Math.max(1, ...speedSamples.map((s) => s.bps));
                    const pts = speedSamples.map((s, i) => {
                      const x = (i / (speedSamples.length - 1)) * 300;
                      const y = 54 - (s.bps / max) * 50;
                      return `${x.toFixed(1)},${y.toFixed(1)}`;
                    });
                    return (
                      <>
                        <polyline
                          fill="none"
                          stroke="var(--tint)"
                          strokeWidth="1.8"
                          strokeLinejoin="round"
                          strokeLinecap="round"
                          points={pts.join(' ')}
                        />
                        <line x1="0" y1="55" x2="300" y2="55" stroke="var(--separator)" strokeWidth="1" />
                      </>
                    );
                  })()}
                </svg>
                <div className="speed-chart-meta mono">
                  {t('峰值')} {formatSpeed(Math.max(...speedSamples.map((s) => s.bps)))}
                </div>
              </div>
            )}
            <div className="grid">
              <div>
                <span className="k">文件大小</span>
                <span className="v mono">{formatBytes(task.totalBytes)}</span>
              </div>
              <div>
                <span className="k">已经下载</span>
                <span className="v mono">
                  {formatBytes(task.doneBytes)} ({pct.toFixed(2)} %)
                </span>
              </div>
              <div>
                <span className="k">传输速度</span>
                <span className="v mono">{formatSpeed(task.speedBps)}</span>
              </div>
              <div>
                <span className="k">剩余时间</span>
                <span className="v mono">{formatEta(task.etaSeconds)}</span>
              </div>
              <div>
                <span className="k">能否续传</span>
                <span className="v">{task.canResume ? '能够' : '不能'}</span>
              </div>
              <div>
                <span className="k">队列优先级</span>
                <span className="v">{TASK_PRIORITY_LABELS[task.priority ?? 1]}</span>
              </div>
              {task.scheduledAt && (
                <div>
                  <span className="k">定时开始</span>
                  <span className="v mono">{new Date(task.scheduledAt).toLocaleString()}</span>
                </div>
              )}
            </div>

            <div className="hash-box">
              <div className="hash-head">
                <span className="k">SHA-256</span>
                {task.sha256 && onCopyText && (
                  <button
                    type="button"
                    className="log-link"
                    onClick={() => onCopyText(task.sha256 || '')}
                  >
                    复制
                  </button>
                )}
              </div>
              <div className="hash-val mono">
                {task.sha256 ||
                  (task.status === 'completed'
                    ? '计算中…'
                    : task.status === 'downloading' || task.status === 'paused' || task.status === 'queued'
                      ? '完成后自动计算'
                      : '暂无')}
              </div>
              {task.checksumFiles != null && (
                <div className="hash-expect">
                  <span>目录任务：已生成 checksums.txt（{task.checksumFiles} 个文件），SHA-256 为清单哈希</span>
                </div>
              )}
              {task.expectedSha256 && (
                <div className="hash-expect mono">
                  <span>期望：{task.expectedSha256}</span>
                  <span className="hash-state" data-state={task.checksumStatus || 'pending'}>
                    {checksumLabel(task.checksumStatus || 'pending')}
                  </span>
                </div>
              )}
            </div>

            <div className="threads">
              <div className="progress-track total">
                <div
                  className="progress-fill"
                  data-done={task.status === 'completed' ? 'true' : 'false'}
                  data-active={task.status === 'downloading' || task.status === 'merging' ? 'true' : 'false'}
                  style={{ '--progress': Math.max(0, Math.min(1, pct / 100)) } as CSSProperties}
                />
              </div>
              <div className="seg-label">各线程的起始位置以及下载进度</div>
              <div className="seg-bars">
                {(task.segments.length ? task.segments : [{ start: 0, end: 0, done: task.doneBytes }]).map(
                  (s, i) => {
                    const span = Math.max(1, s.end - s.start);
                    const p = Math.min(100, (s.done / span) * 100);
                    return (
                      <div key={i} className="seg-bar" title={`#${i + 1}`}>
                        <div
                          className="seg-fill"
                          style={{
                            width: `${p}%`,
                            opacity: 0.35 + (i % 4) * 0.2,
                          }}
                        />
                      </div>
                    );
                  },
                )}
              </div>
              <table className="thread-table">
                <thead>
                  <tr>
                    <th>N.</th>
                    <th>已经下载</th>
                    <th>信息</th>
                  </tr>
                </thead>
                <tbody>
                  {(task.segments.length ? task.segments : [{ start: 0, end: task.totalBytes, done: task.doneBytes }]).map(
                    (s, i) => (
                      <tr key={i}>
                        <td className="mono">{i + 1}</td>
                        <td className="mono">{formatBytes(s.done)}</td>
                        <td>{task.status === 'downloading' ? STATUS_LABELS.downloading : STATUS_LABELS[task.status]}</td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'limit' && (
          <div className="panel">
            <div className="field">
              <span className="k">当前限速</span>
              <span className="v mono">
                {task.speedLimitBps && task.speedLimitBps > 0
                  ? `${formatSpeed(task.speedLimitBps)}（仅本任务）`
                  : '不限'}
              </span>
            </div>
            <div className="field">
              <span className="k">全局限速</span>
              <span className="v mono">见「设置」（与本任务限速同时生效，取更严）</span>
            </div>
            <label className="limit-label" htmlFor="task-limit">
              本任务限速 (B/s，0 = 不限)
            </label>
            <div className="limit-row">
              <input
                id="task-limit"
                className="ldm-input limit-input mono"
                type="number"
                min={0}
                value={limitDraft}
                onChange={(event) => {
                  setLimitDraft(event.target.value);
                  setLimitMsg(null);
                }}
              />
              <AppButton
                variant="primary"
                size="md"
                loading={limitSaving}
                disabled={!onSetSpeedLimit}
                onClick={() => {
                  if (!onSetSpeedLimit) return;
                  const next = Number(limitDraft);
                  if (!Number.isFinite(next) || next < 0) {
                    setLimitMsg('请输入不小于 0 的数字');
                    return;
                  }
                  setLimitSaving(true);
                  setLimitMsg(null);
                  Promise.resolve(onSetSpeedLimit(task.id, Math.floor(next)))
                    .then(() =>
                      setLimitMsg(
                        isMedia
                          ? '已保存；yt-dlp 任务在下次开始/继续时生效'
                          : '已应用',
                      ),
                    )
                    .catch((error: unknown) => {
                      setLimitMsg(error instanceof Error ? error.message : String(error));
                    })
                    .finally(() => setLimitSaving(false));
                }}
              >
                {limitSaving ? '应用中…' : '应用'}
              </AppButton>
            </div>
            <div className="limit-hint">
              示例：2097152 = 2 MB/s。Range 下载立即生效；yt-dlp 使用 --limit-rate，在下次启动时应用。
            </div>
            {limitMsg && <div className="limit-msg">{limitMsg}</div>}

            {isMedia && (
              <div className="quality-block">
                <div className="field" style={{ marginTop: 16 }}>
                  <span className="k">清晰度（yt-dlp）</span>
                  <span className="v">
                    {MEDIA_QUALITY_LABELS[task.mediaQuality || 'best']}
                    {task.mediaQuality ? '' : '（默认）'}
                  </span>
                </div>
                <label className="limit-label" htmlFor="task-quality">
                  选择清晰度
                </label>
                <div className="limit-row">
                  <select
                    id="task-quality"
                    className="ldm-select limit-input"
                    value={qualityDraft}
                    onChange={(event) => {
                      setQualityDraft(event.target.value as MediaQuality);
                      setQualityMsg(null);
                    }}
                  >
                    {(Object.keys(MEDIA_QUALITY_LABELS) as MediaQuality[]).map((key) => (
                      <option key={key} value={key}>
                        {MEDIA_QUALITY_LABELS[key]}
                      </option>
                    ))}
                  </select>
                  <AppButton
                    variant="primary"
                    size="md"
                    disabled={!onSetMediaQuality}
                    onClick={() => {
                      if (!onSetMediaQuality) return;
                      Promise.resolve(onSetMediaQuality(task.id, qualityDraft))
                        .then(() => setQualityMsg('已保存；下次开始/继续时生效'))
                        .catch((error: unknown) => {
                          setQualityMsg(error instanceof Error ? error.message : String(error));
                        });
                    }}
                  >
                    应用
                  </AppButton>
                </div>
                {qualityMsg && <div className="limit-msg">{qualityMsg}</div>}
              </div>
            )}
          </div>
        )}
        {tab === 'complete' && (
          <div className="panel muted">
            完成后行为使用全局设置：「完成后打开所在文件夹」「下载完成后通知」「完成后移动到归档目录」「全部任务结束后的动作」（设置页）。勾选设置后，完成时还会自动计算 SHA-256；填写过期望值的任务会显示校验结果。
            <div className="limit-hint mono" style={{ marginTop: 8 }}>
              目录：{task.savePath}
            </div>
            {task.postProcessSteps?.length ? (
              <div className="hash-box" style={{ marginTop: 10 }}>
                <div className="hash-head">
                  <span className="k">后处理记录</span>
                  {runningPostStep && (
                    <span className="hash-state">
                      进行中 {Math.round(runningPostStep.percent ?? 0)}%
                      {runningPostStep.hardware ? ' · 硬件编码' : ''}
                    </span>
                  )}
                </div>
                {runningPostStep && (
                  <div className="post-progress-wrap">
                    <div className="post-progress-track">
                      <div
                        className="post-progress-fill"
                        style={{ width: `${Math.max(0, Math.min(100, runningPostStep.percent ?? 0))}%` }}
                      />
                    </div>
                    {onCancelPostProcess && (
                      <AppButton
                        variant="quiet"
                        size="sm"
                        tone="danger"
                        icon={<Icon name="close" size={12} />}
                        onClick={() => void onCancelPostProcess(task.id)}
                      >
                        取消转码
                      </AppButton>
                    )}
                  </div>
                )}
                {failedPostStep && !runningPostStep && onRetryPostProcess && (
                  <div className="post-progress-wrap">
                    <span className="hint">
                      后处理未完成：{failedPostStep.detail}
                    </span>
                    <AppButton
                      variant="glass"
                      size="sm"
                      icon={<Icon name="refresh" size={12} />}
                      onClick={() => void onRetryPostProcess(task.id)}
                    >
                      重试后处理
                    </AppButton>
                  </div>
                )}
                {task.postProcessSteps.map((step, index) => (
                  <div key={`${step.at}-${index}`} className="hash-expect" style={{ display: 'block', wordBreak: 'break-all' }}>
                    <span className="mono">
                      [{step.kind}] {step.status}
                      {step.status === 'running' && step.percent != null ? ` ${Math.round(step.percent)}%` : ''}
                      {step.hardware ? ' · GPU' : ''} · {step.detail}
                    </span>
                    {step.output ? <div className="hash-val mono">{step.output}</div> : null}
                  </div>
                ))}
              </div>
            ) : null}
            {task.derivedFiles?.length ? (
              <div className="limit-hint mono" style={{ marginTop: 8 }}>
                后处理产物：
                {task.derivedFiles.map((file) => (
                  <div key={file} style={{ wordBreak: 'break-all' }}>{file}</div>
                ))}
              </div>
            ) : null}
            <div className="limit-hint mono">
              任务日志：logs/tasks/{task.id}.log（UserData/LocalDM 下）
            </div>
            <div className="limit-row" style={{ marginTop: 12 }}>
              <AppButton
                variant="glass"
                size="md"
                icon={<Icon name="download" size={14} />}
                disabled={task.status !== 'completed' || !onOpenFile}
                onClick={() => onOpenFile?.(task)}
              >
                打开文件
              </AppButton>
              <AppButton
                variant="glass"
                size="md"
                icon={<Icon name="folderOpen" size={14} />}
                disabled={!onOpenFolder}
                onClick={() => onOpenFolder?.(task)}
              >
                打开所在文件夹
              </AppButton>
            </div>
          </div>
        )}
      </div>
    </DialogShell>
  );
}
