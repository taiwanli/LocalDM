import { useEffect, useState } from 'react';
import type { SubscriptionFeed, FeedCheckResult } from '@shared/ipc';
import type { TaskPriority } from '@shared/types';
import { TASK_PRIORITY_LABELS } from '@shared/types';
import { Switch } from 'glisse';
import { t } from '../i18n';
import { DialogShell } from './ui/DialogShell';
import { AppButton } from './ui/AppButton';
import { Icon } from './ui/Icon';

interface Props {
  feeds: SubscriptionFeed[];
  onClose: () => void;
  onFeedsChanged: (feeds: SubscriptionFeed[]) => void;
  onTasksChanged?: () => void;
}

interface Draft {
  id?: string;
  name: string;
  url: string;
  enabled: boolean;
  intervalMinutes: number;
  includeKeywords: string;
  excludeKeywords: string;
  useRegex: boolean;
  autoDownload: boolean;
  downloadMode: 'enclosure' | 'link';
  saveDir: string;
  priority: TaskPriority;
}

const EMPTY: Draft = {
  name: '',
  url: '',
  enabled: true,
  intervalMinutes: 60,
  includeKeywords: '',
  excludeKeywords: '',
  useRegex: false,
  autoDownload: true,
  downloadMode: 'enclosure',
  saveDir: '',
  priority: 1,
};

export function SubscriptionsDialog({ feeds, onClose, onFeedsChanged, onTasksChanged }: Props) {
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const bridge = window.localdm;
    if (!bridge) return undefined;
    void bridge
      .listSubscriptions()
      .then((list) => onFeedsChanged(list))
      .catch(() => undefined);
    return bridge.onSubscriptionsUpdated((list) => onFeedsChanged(list));
  }, [onFeedsChanged]);

  const startEdit = (feed: SubscriptionFeed): void => {
    setDraft({
      id: feed.id,
      name: feed.name,
      url: feed.url,
      enabled: feed.enabled,
      intervalMinutes: feed.intervalMinutes,
      includeKeywords: feed.includeKeywords,
      excludeKeywords: feed.excludeKeywords,
      useRegex: feed.useRegex,
      autoDownload: feed.autoDownload,
      downloadMode: feed.downloadMode,
      saveDir: feed.saveDir || '',
      priority: (feed.priority ?? 1) as TaskPriority,
    });
    setMessage(null);
    setError(null);
  };

  const save = async (): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    if (!draft.url.trim()) {
      setError(t('请填写订阅地址（RSS / Atom）'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const list = await bridge.saveSubscription({
        id: draft.id,
        name: draft.name.trim(),
        url: draft.url.trim(),
        enabled: draft.enabled,
        intervalMinutes: draft.intervalMinutes,
        includeKeywords: draft.includeKeywords,
        excludeKeywords: draft.excludeKeywords,
        useRegex: draft.useRegex,
        autoDownload: draft.autoDownload,
        downloadMode: draft.downloadMode,
        saveDir: draft.saveDir.trim() || undefined,
        priority: draft.priority,
      });
      onFeedsChanged(list);
      setDraft(EMPTY);
      setMessage(t('订阅已保存'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    setBusy(true);
    try {
      const list = await bridge.removeSubscription(id);
      onFeedsChanged(list);
      if (draft.id === id) setDraft(EMPTY);
      setMessage(t('订阅已删除'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const check = async (id?: string): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const results: FeedCheckResult[] = await bridge.checkSubscriptions(id);
      if (!results.length) {
        setMessage(t('没有启用的订阅'));
      } else {
        const added = results.reduce((sum, r) => sum + r.added, 0);
        const matched = results.reduce((sum, r) => sum + r.matched, 0);
        const errs = results.filter((r) => r.error);
        setMessage(
          `${t('检查完成')}：${t('匹配')} ${matched} · ${t('新增')} ${added}${errs.length ? ` · ${t('失败')} ${errs.length}（${errs[0].error || ''}）` : ''}`,
        );
        if (added > 0) onTasksChanged?.();
      }
      const fresh = await bridge.listSubscriptions();
      onFeedsChanged(fresh);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogShell
      title={t('RSS / Atom 订阅')}
      subtitle={t('订阅源会按设定间隔轮询；可用关键词或正则过滤标题，仅新条目会自动创建下载任务（每次最多 20 条）。')}
      icon={<Icon name="rss" size={18} />}
      width={760}
      maxHeight="min(88vh, 800px)"
      onClose={onClose}
      busy={busy}
      footer={
        <AppButton variant="glass" size="md" onClick={onClose} disabled={busy}>
          {t('关闭')}
        </AppButton>
      }
    >
      <div className="subscriptions">
        <section className="ldm-card subscriptions-card">
          <div className="subscriptions-card-title">
            {draft.id ? `${t('编辑订阅')} · ${draft.name || draft.id}` : t('新增订阅')}
          </div>
          <label className="form-field">
            <span>{t('订阅地址')}</span>
            <input
              className="ldm-input mono"
              value={draft.url}
              onChange={(e) => setDraft({ ...draft, url: e.target.value })}
              placeholder="https://example.com/feed.xml"
              spellCheck={false}
            />
          </label>
          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('名称（可选）')}</span>
              <input
                className="ldm-input"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label className="form-field">
              <span>{t('检查间隔（分钟，5–1440）')}</span>
              <input
                className="ldm-input"
                type="number"
                min={5}
                max={1440}
                value={draft.intervalMinutes}
                onChange={(e) => setDraft({ ...draft, intervalMinutes: Number(e.target.value) || 60 })}
              />
            </label>
            <label className="form-field">
              <span>{t('包含关键词（逗号分隔，留空＝全部）')}</span>
              <input
                className="ldm-input"
                value={draft.includeKeywords}
                onChange={(e) => setDraft({ ...draft, includeKeywords: e.target.value })}
              />
            </label>
            <label className="form-field">
              <span>{t('排除关键词（逗号分隔）')}</span>
              <input
                className="ldm-input"
                value={draft.excludeKeywords}
                onChange={(e) => setDraft({ ...draft, excludeKeywords: e.target.value })}
              />
            </label>
            <label className="form-field">
              <span>{t('下载地址来源')}</span>
              <select
                className="ldm-select"
                value={draft.downloadMode}
                onChange={(e) => setDraft({ ...draft, downloadMode: e.target.value as 'enclosure' | 'link' })}
              >
                <option value="enclosure">{t('优先附件链接（enclosure）')}</option>
                <option value="link">{t('条目页面链接')}</option>
              </select>
            </label>
            <label className="form-field">
              <span>{t('优先级')}</span>
              <select
                className="ldm-select"
                value={draft.priority}
                onChange={(e) => setDraft({ ...draft, priority: Number(e.target.value) as TaskPriority })}
              >
                {([0, 1, 2] as TaskPriority[]).map((value) => (
                  <option key={value} value={value}>
                    {TASK_PRIORITY_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="form-field">
            <span>{t('保存目录（可选，留空＝默认下载目录）')}</span>
            <input
              className="ldm-input mono"
              value={draft.saveDir}
              onChange={(e) => setDraft({ ...draft, saveDir: e.target.value })}
            />
          </label>
          <div className="subscriptions-switches">
            <label className="switch-label">
              <Switch
                checked={draft.enabled}
                onCheckedChange={(checked) => setDraft({ ...draft, enabled: checked })}
                aria-label={t('启用轮询')}
              />
              <span>{t('启用轮询')}</span>
            </label>
            <label className="switch-label">
              <Switch
                checked={draft.autoDownload}
                onCheckedChange={(checked) => setDraft({ ...draft, autoDownload: checked })}
                aria-label={t('自动创建下载任务')}
              />
              <span>{t('自动创建下载任务')}</span>
            </label>
            <label className="switch-label">
              <Switch
                checked={draft.useRegex}
                onCheckedChange={(checked) => setDraft({ ...draft, useRegex: checked })}
                aria-label={t('关键词按正则表达式解析')}
              />
              <span>{t('关键词按正则表达式解析')}</span>
            </label>
          </div>
          <div className="subscriptions-actions">
            <AppButton
              variant="primary"
              size="md"
              icon={<Icon name="check" size={14} />}
              loading={busy}
              onClick={() => void save()}
            >
              {busy ? t('处理中…') : draft.id ? t('保存修改') : t('添加订阅')}
            </AppButton>
            {draft.id && (
              <AppButton variant="glass" size="md" onClick={() => setDraft(EMPTY)}>
                {t('取消编辑')}
              </AppButton>
            )}
            <AppButton
              variant="glass"
              size="md"
              icon={<Icon name="refresh" size={14} />}
              disabled={busy}
              onClick={() => void check()}
            >
              {t('立即检查全部')}
            </AppButton>
          </div>
          {message && <div className="ldm-hint subscriptions-msg">{message}</div>}
          {error && <div className="ldm-hint is-error subscriptions-msg">{error}</div>}
        </section>

        <section className="ldm-card subscriptions-card">
          <div className="subscriptions-card-title">
            {t('已配置订阅')} · {feeds.length}
          </div>
          {feeds.length === 0 && <div className="ldm-hint">{t('暂无订阅')}</div>}
          {feeds.map((feed) => (
            <div key={feed.id} className="feed-row">
              <div className="feed-main">
                <div className="feed-name">
                  {feed.name} {feed.enabled ? '' : `（${t('已停用')}）`}
                </div>
                <div className="feed-url mono">{feed.url}</div>
                <div className="feed-meta">
                  {t('间隔')} {feed.intervalMinutes} {t('分钟')} · {t('已见')} {feed.seenCount ?? 0} ·{' '}
                  {feed.lastCheckedAt ? `${t('上次检查')} ${new Date(feed.lastCheckedAt).toLocaleString()}` : t('尚未检查')}
                  {feed.lastFound !== undefined ? ` · ${t('上次新增')} ${feed.lastFound}` : ''}
                  {feed.lastError ? ` · ${t('错误')}：${feed.lastError}` : ''}
                </div>
              </div>
              <div className="feed-actions">
                <AppButton variant="quiet" size="sm" disabled={busy} onClick={() => void check(feed.id)}>
                  {t('检查')}
                </AppButton>
                <AppButton variant="quiet" size="sm" disabled={busy} onClick={() => startEdit(feed)}>
                  {t('编辑')}
                </AppButton>
                <AppButton variant="quiet" size="sm" tone="danger" disabled={busy} onClick={() => void remove(feed.id)}>
                  {t('删除')}
                </AppButton>
              </div>
            </div>
          ))}
        </section>
      </div>
    </DialogShell>
  );
}