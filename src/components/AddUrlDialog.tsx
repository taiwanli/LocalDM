import { useMemo, useState } from 'react';
import { parseHeadersText } from '@shared/url';
import { normalizeDownloadUrl, isYtDlpUrl, isM3u8Url } from '@shared/media';
import {
  DUPLICATE_POLICY_LABELS,
  MEDIA_AUDIO_FORMAT_LABELS,
  MEDIA_QUALITY_LABELS,
  RECURRENCE_LABELS,
  TASK_PRIORITY_LABELS,
  STATUS_LABELS,
  WEEKDAY_LABELS,
} from '@shared/types';
import type {
  DuplicatePolicy,
  MediaAudioFormat,
  MediaQuality,
  RecurrenceRule,
  TaskPriority,
} from '@shared/types';
import type {
  BatchAddOptions,
  BatchAddResult,
  DuplicateCheckResult,
  PlaylistProbeResult,
} from '@shared/ipc';
import { t } from '../i18n';
import { DialogShell } from './ui/DialogShell';
import { AppButton } from './ui/AppButton';
import { Icon } from './ui/Icon';

interface Props {
  askVideoQuality?: boolean;
  defaultSaveDir?: string;
  aria2Available?: boolean;
  duplicatePolicy?: DuplicatePolicy;
  initialText?: string;
  onClose: () => void;
  onSubmit: (
    urls: string[],
    options?: BatchAddOptions,
    actionOverride?: 'copy' | 'overwrite' | 'skip',
  ) => Promise<BatchAddResult>;
  onProbeFormats?: (url: string) => Promise<{
    title: string;
    formats: Array<{ formatId: string; note: string; height?: number }>;
  } | null>;
  onProbePlaylist?: (url: string) => Promise<PlaylistProbeResult | null>;
  onChooseDirectory?: () => Promise<string | null>;
  onCheckDuplicate?: (url: string) => Promise<DuplicateCheckResult>;
}

/** Pull http(s)/magnet URLs out of free text (share text, multiple lines, space separated). */
export function extractUrlsFromText(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw: string): void => {
    const cleaned = raw.trim().replace(/[)\]}>.,;，。；]+$/g, '');
    if (!cleaned) return;
    const normalized = normalizeDownloadUrl(cleaned);
    if (!/^(https?:\/\/|magnet:\?)/i.test(normalized)) return;
    if (seen.has(normalized)) return;
    seen.add(normalized);
    out.push(normalized);
  };
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const matches = line.match(/magnet:\?[^\s]+|https?:\/\/[^\s]+/gi);
    if (matches && matches.length) {
      for (const m of matches) push(m);
      continue;
    }
    if (!/\s/.test(line)) push(line);
  }
  return out;
}

/** P0: URL(s) + one primary action; advanced options collapsed. */
export function AddUrlDialog({
  askVideoQuality,
  defaultSaveDir,
  aria2Available = true,
  duplicatePolicy = 'ask',
  initialText = '',
  onClose,
  onSubmit,
  onProbeFormats,
  onProbePlaylist,
  onChooseDirectory,
  onCheckDuplicate,
}: Props) {
  const [urlText, setUrlText] = useState(initialText);
  const [headersText, setHeadersText] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [quality, setQuality] = useState<MediaQuality>('best');
  const [probing, setProbing] = useState(false);
  const [probeInfo, setProbeInfo] = useState<string | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [saveDir, setSaveDir] = useState(defaultSaveDir || '');
  const [startPaused, setStartPaused] = useState(false);
  const [priority, setPriority] = useState<TaskPriority>(1);
  const [sha256Input, setSha256Input] = useState('');
  const [scheduledLocal, setScheduledLocal] = useState('');
  const [mediaSubtitles, setMediaSubtitles] = useState(false);
  const [mediaThumbnail, setMediaThumbnail] = useState(false);
  const [audioFormat, setAudioFormat] = useState<MediaAudioFormat | ''>('');
  const [repeatRule, setRepeatRule] = useState<RecurrenceRule>('none');
  const [repeatWeekday, setRepeatWeekday] = useState(1);
  const [repeatTime, setRepeatTime] = useState('09:00');
  const [repeatCatchUp, setRepeatCatchUp] = useState(true);
  const [playlistProbing, setPlaylistProbing] = useState(false);
  const [playlistInfo, setPlaylistInfo] = useState<PlaylistProbeResult | null>(null);
  const [playlistError, setPlaylistError] = useState<string | null>(null);
  const [playlistSelected, setPlaylistSelected] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [resultInfo, setResultInfo] = useState<string | null>(null);
  const [pendingDup, setPendingDup] = useState<{
    url: string;
    dup: DuplicateCheckResult;
  } | null>(null);

  const urls = useMemo(() => extractUrlsFromText(urlText), [urlText]);
  const multi = urls.length > 1;
  const firstUrl = urls[0] || '';
  const isPlatform = !multi && firstUrl ? isYtDlpUrl(firstUrl) : false;
  const isHls = !multi && firstUrl ? isM3u8Url(firstUrl) : false;
  const isMagnet = !multi && /^magnet:\?/i.test(firstUrl);
  const selectedPlaylistEntries = useMemo(() => {
    if (!playlistInfo?.isPlaylist) return [];
    return playlistInfo.entries.filter((entry) => playlistSelected.includes(entry.id));
  }, [playlistInfo, playlistSelected]);
  const canSubmit = urls.length > 0;

  const sha256Trimmed = sha256Input.trim();
  const sha256Invalid = sha256Trimmed !== '' && !/^[a-fA-F0-9]{64}$/.test(sha256Trimmed);

  const engineHint =
    urls.length === 0
      ? t('粘贴 http(s) 或 magnet 链接，支持一次粘贴多条')
      : multi
        ? `${t('已识别')} ${urls.length} ${t('条链接，将按顺序批量添加')}`
        : isMagnet
          ? aria2Available
            ? t('将使用 BT（aria2）')
            : t('磁力链接：未检测到 aria2c，请先在设置配置路径或放置 resources/bin/aria2c.exe')
          : isPlatform
            ? t('将使用 yt-dlp 下载平台视频')
            : isHls
              ? t('将使用 HLS 下载')
              : t('将使用 Range 多线程下载');

  const buildOptions = (): BatchAddOptions => {
    const headers = parseHeadersText(headersText);
    let scheduledAt: string | undefined;
    if (scheduledLocal) {
      const when = new Date(scheduledLocal);
      if (Number.isFinite(when.getTime())) scheduledAt = when.toISOString();
    }
    return {
      headers: Object.keys(headers).length ? headers : undefined,
      mediaQuality: advanced && (multi || isPlatform || isHls) ? quality : undefined,
      saveDir: advanced ? saveDir.trim() || undefined : undefined,
      startPaused: advanced ? startPaused : false,
      priority: advanced ? priority : undefined,
      expectedSha256: advanced && !multi ? sha256Trimmed || undefined : undefined,
      scheduledAt: advanced ? scheduledAt : undefined,
      mediaSubtitles: advanced && mediaSubtitles ? true : undefined,
      mediaThumbnail: advanced && mediaThumbnail ? true : undefined,
      mediaAudioFormat: advanced && audioFormat ? audioFormat : undefined,
      repeatRule: advanced && repeatRule !== 'none' ? repeatRule : undefined,
      repeatWeekday: advanced && repeatRule === 'weekly' ? repeatWeekday : undefined,
      repeatTime: advanced && repeatRule !== 'none' ? repeatTime : undefined,
      repeatCatchUp: advanced && repeatRule !== 'none' ? repeatCatchUp : undefined,
    };
  };

  const finishWithResult = (res: BatchAddResult): void => {
    const parts: string[] = [];
    if (res.added) parts.push(`${t('已添加')} ${res.added}`);
    if (res.overwritten) parts.push(`${t('已覆盖')} ${res.overwritten}`);
    if (res.skipped) parts.push(`${t('已跳过')} ${res.skipped}`);
    if (res.errors.length) {
      setSubmitError(
        res.errors
          .slice(0, 3)
          .map((e) => `${e.url.slice(0, 48)}: ${e.error}`)
          .join('\n') + (res.errors.length > 3 ? `\n… ${t('共')} ${res.errors.length} ${t('条失败')}` : ''),
      );
    }
    if (res.added + res.overwritten > 0) {
      if (!res.skipped && !res.errors.length) {
        onClose();
        return;
      }
      setResultInfo(parts.join(' · '));
      return;
    }
    if (res.skipped && !res.errors.length) {
      setResultInfo(`${t('已跳过')} ${res.skipped} ${t('条重复链接')}`);
    }
  };

  const runSubmit = async (actionOverride?: 'copy' | 'overwrite' | 'skip'): Promise<void> => {
    setSubmitting(true);
    setSubmitError(null);
    try {
      let res: BatchAddResult;
      if (selectedPlaylistEntries.length > 0) {
        res = { added: 0, skipped: 0, overwritten: 0, errors: [] };
        const baseOptions = buildOptions();
        for (const entry of selectedPlaylistEntries) {
          const single = await onSubmit([entry.url], { ...baseOptions, title: entry.title }, actionOverride);
          res.added += single.added;
          res.skipped += single.skipped;
          res.overwritten += single.overwritten;
          res.errors.push(...single.errors);
        }
      } else {
        res = await onSubmit(urls, buildOptions(), actionOverride);
      }
      setPendingDup(null);
      finishWithResult(res);
    } catch (error: unknown) {
      setSubmitError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubmitting(false);
    }
  };

  const submit = async (): Promise<void> => {
    if (submitting || !canSubmit) return;
    if (sha256Invalid) {
      setSubmitError(t('SHA-256 必须是 64 位十六进制字符串'));
      return;
    }
    if (advanced && scheduledLocal) {
      const when = new Date(scheduledLocal).getTime();
      if (!Number.isFinite(when)) {
        setSubmitError(t('定时开始时间格式不正确'));
        return;
      }
      if (when <= Date.now()) {
        setSubmitError(t('定时开始时间需晚于当前时间'));
        return;
      }
    }
    if (multi && sha256Trimmed) {
      setSubmitError(t('期望 SHA-256 仅支持单条链接'));
      return;
    }
    if (advanced && repeatRule !== 'none' && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(repeatTime)) {
      setSubmitError(t('重复时间格式应为 HH:mm'));
      return;
    }
    // Single URL + "ask" policy: check for duplicates before enqueueing.
    if (!multi && duplicatePolicy === 'ask' && onCheckDuplicate) {
      setSubmitting(true);
      setSubmitError(null);
      try {
        const dup = await onCheckDuplicate(urls[0]);
        if (dup.active.length || dup.completed.length) {
          setPendingDup({ url: urls[0], dup });
          return;
        }
      } catch {
        /* duplicate check is advisory; fall through to normal submit */
      } finally {
        setSubmitting(false);
      }
    }
    await runSubmit();
  };

  const submitLabel = submitting
    ? t('添加中…')
    : selectedPlaylistEntries.length > 0
      ? `${t('按播放列表添加')} (${selectedPlaylistEntries.length})`
      : multi
        ? `${t('批量添加')} (${urls.length})`
        : t('添加并下载');

  return (
    <DialogShell
      title={t('添加下载')}
      subtitle={t('支持单条或批量链接，按 Ctrl/⌘ + Enter 快速提交')}
      icon={<Icon name="add" size={19} />}
      width={560}
      maxHeight="min(90vh, 800px)"
      onClose={onClose}
      busy={submitting}
      footer={
        <>
          <AppButton variant="glass" size="md" onClick={onClose} disabled={submitting}>
            {t('取消')}
          </AppButton>
          <AppButton
            variant="primary"
            size="md"
            icon={<Icon name="download" size={15} />}
            loading={submitting}
            disabled={!canSubmit || submitting}
            onClick={() => void submit()}
          >
            {submitLabel}
          </AppButton>
        </>
      }
    >
      <div className="add-url">
        <textarea
          className="ldm-textarea urls"
          placeholder={t('粘贴下载链接或磁力链接（每行一条，可批量）')}
          value={urlText}
          onChange={(e) => setUrlText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && canSubmit) void submit();
          }}
          rows={multi || urlText.includes('\n') ? 5 : 2}
          autoFocus
          spellCheck={false}
        />

        <div className={`engine-hint${multi ? ' is-batch' : ''}`}>
          <span className="engine-dot" aria-hidden="true" />
          <span>{engineHint}</span>
        </div>
        {multi && (
          <div className="batch-preview mono">
            {urls.slice(0, 3).map((u) => `${u.slice(0, 72)}${u.length > 72 ? '…' : ''}`).join('\n')}
            {urls.length > 3 ? `\n… +${urls.length - 3}` : ''}
          </div>
        )}
        {!multi && firstUrl && /^https?:\/\//i.test(firstUrl) && firstUrl !== urlText.trim() && (
          <div className="ldm-hint url-normalized mono">
            {t('将使用')}：{firstUrl}
          </div>
        )}

        <button
          type="button"
          className="advanced-toggle"
          aria-expanded={advanced}
          onClick={() => setAdvanced((v) => !v)}
        >
          <Icon name={advanced ? 'chevronLeft' : 'chevronRight'} size={14} />
          <span>{advanced ? t('收起高级选项') : t('高级选项（可选）')}</span>
        </button>

        {advanced && (
          <div className="advanced-panel">
            {(multi || isPlatform || isHls) && (
              <label className="form-field">
                <span>{t('清晰度')}</span>
                <select
                  className="ldm-select"
                  value={quality}
                  onChange={(e) => setQuality(e.target.value as MediaQuality)}
                >
                  {(Object.keys(MEDIA_QUALITY_LABELS) as MediaQuality[]).map((key) => (
                    <option key={key} value={key}>
                      {t(MEDIA_QUALITY_LABELS[key])}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {askVideoQuality && isPlatform && onProbeFormats && (
              <AppButton
                variant="glass"
                size="sm"
                icon={<Icon name="search" size={13} />}
                loading={probing}
                disabled={probing || !canSubmit}
                onClick={() => {
                  setProbing(true);
                  setProbeError(null);
                  setProbeInfo(null);
                  void onProbeFormats(firstUrl)
                    .then((info) => {
                      if (!info) {
                        setProbeInfo(t('无法解析格式'));
                        return;
                      }
                      const top = info.formats
                        .filter((f) => f.height)
                        .slice(0, 4)
                        .map((f) => `${f.height}p`)
                        .join(' · ');
                      setProbeInfo(`${info.title}${top ? ` · ${top}` : ''}`);
                    })
                    .catch((err: unknown) => {
                      setProbeError(err instanceof Error ? err.message : String(err));
                    })
                    .finally(() => setProbing(false));
                }}
              >
                {probing ? t('解析中…') : t('探测可选格式')}
              </AppButton>
            )}
            {probeInfo && <div className="ldm-hint">{probeInfo}</div>}
            {probeError && <div className="ldm-hint is-error">{probeError}</div>}
            {isPlatform && onProbePlaylist && (
              <AppButton
                variant="glass"
                size="sm"
                icon={<Icon name="list" size={13} />}
                loading={playlistProbing}
                disabled={playlistProbing || !canSubmit}
                onClick={() => {
                  setPlaylistProbing(true);
                  setPlaylistError(null);
                  setPlaylistInfo(null);
                  void onProbePlaylist(firstUrl)
                    .then((info) => {
                      if (!info) {
                        setPlaylistError(t('无法解析播放列表'));
                        return;
                      }
                      setPlaylistInfo({ ...info, isPlaylist: info.isPlaylist && info.entries.length > 1 });
                      setPlaylistSelected(info.isPlaylist ? info.entries.map((entry) => entry.id) : []);
                      if (!info.isPlaylist) setPlaylistError(t('该链接不是播放列表或合集'));
                    })
                    .catch((err: unknown) => {
                      setPlaylistError(err instanceof Error ? err.message : String(err));
                    })
                    .finally(() => setPlaylistProbing(false));
                }}
              >
                {playlistProbing ? t('解析中…') : t('解析播放列表 / 合集')}
              </AppButton>
            )}
            {playlistError && <div className="ldm-hint is-error">{playlistError}</div>}
            {playlistInfo?.isPlaylist && (
              <div className="playlist-box">
                <div className="dup-title">
                  {playlistInfo.title || t('播放列表')} · {t('已选')} {playlistSelected.length} / {playlistInfo.entries.length}
                </div>
                <div className="playlist-actions">
                  <AppButton
                    variant="quiet"
                    size="sm"
                    onClick={() => setPlaylistSelected(playlistInfo.entries.map((entry) => entry.id))}
                  >
                    {t('全选')}
                  </AppButton>
                  <AppButton variant="quiet" size="sm" onClick={() => setPlaylistSelected([])}>
                    {t('全不选')}
                  </AppButton>
                </div>
                <div className="playlist-list">
                  {playlistInfo.entries.slice(0, 100).map((entry, index) => (
                    <label key={entry.id} className="check-line playlist-row">
                      <input
                        type="checkbox"
                        className="ldm-checkbox"
                        checked={playlistSelected.includes(entry.id)}
                        onChange={(e) =>
                          setPlaylistSelected((prev) =>
                            e.target.checked ? [...prev, entry.id] : prev.filter((id) => id !== entry.id),
                          )
                        }
                      />
                      <span className="playlist-title">
                        {index + 1}. {entry.title || entry.url}
                      </span>
                    </label>
                  ))}
                  {playlistInfo.entries.length > 100 && (
                    <div className="ldm-hint">{t('仅显示前 100 条')}</div>
                  )}
                </div>
              </div>
            )}

            <label className="form-field">
              <span>{t('保存目录（留空＝按分类归档）')}</span>
              <div className="dir-row">
                <input
                  className="ldm-input mono"
                  value={saveDir}
                  onChange={(e) => setSaveDir(e.target.value)}
                  placeholder={defaultSaveDir || t('默认')}
                  spellCheck={false}
                />
                {onChooseDirectory && (
                  <AppButton
                    variant="glass"
                    size="md"
                    icon={<Icon name="folderOpen" size={14} />}
                    onClick={() => {
                      void onChooseDirectory().then((dir) => {
                        if (dir) setSaveDir(dir);
                      });
                    }}
                  >
                    {t('浏览…')}
                  </AppButton>
                )}
              </div>
            </label>
            <label className="form-field">
              <span>{t('请求头 Cookie / Authorization（可选）')}</span>
              <textarea
                className="ldm-textarea headers"
                value={headersText}
                onChange={(e) => setHeadersText(e.target.value)}
                rows={3}
                spellCheck={false}
                placeholder="Cookie: …"
              />
            </label>
            <div className="form-grid-2">
              <label className="form-field">
                <span>{t('队列优先级')}</span>
                <select
                  className="ldm-select"
                  value={priority}
                  onChange={(e) => setPriority(Number(e.target.value) as TaskPriority)}
                >
                  {([0, 1, 2] as TaskPriority[]).map((value) => (
                    <option key={value} value={value}>
                      {t(TASK_PRIORITY_LABELS[value])}
                    </option>
                  ))}
                </select>
              </label>
              <label className="form-field">
                <span>{t('定时开始（可选，留空＝立即）')}</span>
                <input
                  className="ldm-input"
                  type="datetime-local"
                  value={scheduledLocal}
                  onChange={(e) => setScheduledLocal(e.target.value)}
                />
              </label>
            </div>

            {(isPlatform || multi || isHls) && (
              <div className="advanced-group">
                <span className="form-group-title">{t('媒体附加选项（仅 yt-dlp）')}</span>
                <label className="check-line">
                  <input
                    type="checkbox"
                    className="ldm-checkbox"
                    checked={mediaSubtitles}
                    onChange={(e) => setMediaSubtitles(e.target.checked)}
                  />
                  <span>{t('下载字幕并转为 SRT（中/英优先）')}</span>
                </label>
                <label className="check-line">
                  <input
                    type="checkbox"
                    className="ldm-checkbox"
                    checked={mediaThumbnail}
                    onChange={(e) => setMediaThumbnail(e.target.checked)}
                  />
                  <span>{t('下载并嵌入封面缩略图')}</span>
                </label>
                <label className="form-field">
                  <span>{t('仅提取音频格式（留空＝不提取）')}</span>
                  <select
                    className="ldm-select"
                    value={audioFormat}
                    onChange={(e) => setAudioFormat(e.target.value as MediaAudioFormat | '')}
                  >
                    <option value="">{t('不提取')}</option>
                    {(Object.keys(MEDIA_AUDIO_FORMAT_LABELS) as Array<Exclude<MediaAudioFormat, ''>>).map((key) => (
                      <option key={key} value={key}>
                        {MEDIA_AUDIO_FORMAT_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}

            <label className="form-field">
              <span>{t('周期重复计划')}</span>
              <select
                className="ldm-select"
                value={repeatRule}
                onChange={(e) => setRepeatRule(e.target.value as RecurrenceRule)}
              >
                {(Object.keys(RECURRENCE_LABELS) as RecurrenceRule[]).map((key) => (
                  <option key={key} value={key}>
                    {t(RECURRENCE_LABELS[key])}
                  </option>
                ))}
              </select>
            </label>
            {repeatRule !== 'none' && (
              <>
                {repeatRule === 'weekly' && (
                  <label className="form-field">
                    <span>{t('每周哪一天')}</span>
                    <select
                      className="ldm-select"
                      value={repeatWeekday}
                      onChange={(e) => setRepeatWeekday(Number(e.target.value))}
                    >
                      {Object.keys(WEEKDAY_LABELS).map(Number).map((day) => (
                        <option key={day} value={day}>
                          {t(WEEKDAY_LABELS[day])}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="form-field">
                  <span>{t('执行时间（本地时间 HH:mm）')}</span>
                  <input
                    className="ldm-input"
                    type="time"
                    value={repeatTime}
                    onChange={(e) => setRepeatTime(e.target.value)}
                  />
                </label>
                <label className="check-line">
                  <input
                    type="checkbox"
                    className="ldm-checkbox"
                    checked={repeatCatchUp}
                    onChange={(e) => setRepeatCatchUp(e.target.checked)}
                  />
                  <span>{t('错过时段后立即补跑')}</span>
                </label>
              </>
            )}

            <label className="form-field">
              <span>{t('期望 SHA-256（可选，完成后自动校验）')}</span>
              <input
                className="ldm-input mono"
                value={sha256Input}
                onChange={(e) => setSha256Input(e.target.value)}
                placeholder={multi ? t('批量添加时不可用') : '64 hex characters'}
                spellCheck={false}
                disabled={multi}
              />
            </label>
            {sha256Invalid && <div className="ldm-hint is-error">{t('SHA-256 应为 64 位十六进制字符')}</div>}
            <label className="check-line">
              <input
                type="checkbox"
                className="ldm-checkbox"
                checked={startPaused}
                onChange={(e) => setStartPaused(e.target.checked)}
              />
              <span>{t('暂停开始（入队后不自动下载）')}</span>
            </label>
            <div className="ldm-hint">
              {t('重复链接策略')}：{t(DUPLICATE_POLICY_LABELS[duplicatePolicy])}
            </div>
          </div>
        )}

        {pendingDup && (
          <div className="dup-box">
            <div className="dup-title">
              <Icon name="alert" size={15} />
              <span>{t('发现相同链接的任务')}</span>
            </div>
            {pendingDup.dup.active.map((task) => (
              <div key={task.id} className="ldm-hint mono">
                {task.filename} · {t(STATUS_LABELS[task.status])}
              </div>
            ))}
            {pendingDup.dup.completed.map((task) => (
              <div key={task.id} className="ldm-hint mono">
                {task.filename} · {t('已完成')}
              </div>
            ))}
            <div className="dup-actions">
              <AppButton variant="glass" size="sm" onClick={onClose} disabled={submitting}>
                {t('跳过并关闭')}
              </AppButton>
              <AppButton
                variant="glass"
                size="sm"
                onClick={() => void runSubmit('copy')}
                disabled={submitting}
              >
                {t('新建副本')}
              </AppButton>
              <AppButton
                variant="danger"
                size="sm"
                onClick={() => void runSubmit('overwrite')}
                disabled={submitting}
              >
                {t('覆盖旧任务与文件')}
              </AppButton>
            </div>
          </div>
        )}

        {resultInfo && <div className="ldm-hint add-result">{resultInfo}</div>}
        {submitError && <div className="ldm-hint is-error add-result">{submitError}</div>}
      </div>
    </DialogShell>
  );
}