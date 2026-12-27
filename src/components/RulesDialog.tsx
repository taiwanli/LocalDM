import { useEffect, useState } from 'react';
import type { DownloadRule, RuleResolution, RuleSource } from '@shared/rules';
import { RULE_SOURCE_LABELS } from '@shared/rules';
import type { Category, TaskPriority } from '@shared/types';
import { CATEGORY_LABELS, TASK_PRIORITY_LABELS } from '@shared/types';
import { Switch } from 'glisse';
import { t } from '../i18n';
import { DialogShell } from './ui/DialogShell';
import { AppButton } from './ui/AppButton';
import { Icon } from './ui/Icon';

interface Props {
  onClose: () => void;
  onRulesChanged?: (rules: DownloadRule[]) => void;
}

interface Draft {
  id?: string;
  name: string;
  enabled: boolean;
  domains: string;
  extensions: string;
  keywords: string;
  sources: RuleSource[];
  saveDir: string;
  filenameTemplate: string;
  category: '' | Category;
  priority: '' | '0' | '1' | '2';
  speedLimitKb: string;
  startPaused: boolean;
  mirrors: string;
}

const EMPTY: Draft = {
  name: '',
  enabled: true,
  domains: '',
  extensions: '',
  keywords: '',
  sources: [],
  saveDir: '',
  filenameTemplate: '',
  category: '',
  priority: '',
  speedLimitKb: '',
  startPaused: false,
  mirrors: '',
};

const SOURCES = Object.keys(RULE_SOURCE_LABELS) as RuleSource[];

function splitList(value: string): string[] {
  return value
    .split(/[\r\n,;]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function draftFromRule(rule: DownloadRule): Draft {
  return {
    id: rule.id,
    name: rule.name,
    enabled: rule.enabled,
    domains: (rule.match.domains || []).join(', '),
    extensions: (rule.match.extensions || []).join(', '),
    keywords: (rule.match.keywords || []).join(', '),
    sources: rule.match.sources || [],
    saveDir: rule.action.saveDir || '',
    filenameTemplate: rule.action.filenameTemplate || '',
    category: rule.action.category || '',
    priority: rule.action.priority === undefined ? '' : String(rule.action.priority) as Draft['priority'],
    speedLimitKb: rule.action.speedLimitBps ? String(Math.round(rule.action.speedLimitBps / 1024)) : '',
    startPaused: Boolean(rule.action.startPaused),
    mirrors: (rule.action.mirrors || []).join('\n'),
  };
}

export function RulesDialog({ onClose, onRulesChanged }: Props) {
  const [rules, setRules] = useState<DownloadRule[]>([]);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState('https://example.com/files/archive.zip');
  const [previewSource, setPreviewSource] = useState<RuleSource>('manual');
  const [preview, setPreview] = useState<RuleResolution | null>(null);

  useEffect(() => {
    const bridge = window.localdm;
    if (!bridge?.listRules) return;
    void bridge
      .listRules()
      .then((list) => setRules(list))
      .catch(() => undefined);
  }, []);

  const applyList = (list: DownloadRule[]): void => {
    setRules(list);
    onRulesChanged?.(list);
  };

  const save = async (): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    const payload: DownloadRule = {
      id: draft.id || `rule-${Date.now().toString(36)}`,
      name: draft.name.trim() || t('未命名规则'),
      enabled: draft.enabled,
      match: {
        domains: splitList(draft.domains),
        extensions: splitList(draft.extensions),
        keywords: splitList(draft.keywords),
        sources: draft.sources,
      },
      action: {
        ...(draft.saveDir.trim() ? { saveDir: draft.saveDir.trim() } : {}),
        ...(draft.filenameTemplate.trim() ? { filenameTemplate: draft.filenameTemplate.trim() } : {}),
        ...(draft.category ? { category: draft.category } : {}),
        ...(draft.priority !== ''
          ? { priority: Number(draft.priority) as TaskPriority }
          : {}),
        ...(Number(draft.speedLimitKb) > 0
          ? { speedLimitBps: Math.max(1, Math.floor(Number(draft.speedLimitKb))) * 1024 }
          : {}),
        ...(draft.startPaused ? { startPaused: true } : {}),
        ...(splitList(draft.mirrors).length ? { mirrors: splitList(draft.mirrors) } : {}),
      },
    };
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await bridge.saveRule(payload);
      applyList(result.rules);
      setDraft(EMPTY);
      setMessage(t('规则已保存'));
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
      await bridge.removeRule(id);
      const fresh = await bridge.listRules();
      applyList(fresh);
      if (draft.id === id) setDraft(EMPTY);
      setMessage(t('规则已删除'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const runPreview = async (): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge?.previewRule || !previewUrl.trim()) return;
    try {
      const result = await bridge.previewRule(previewUrl.trim(), previewSource);
      setPreview(result);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const toggleSource = (source: RuleSource): void => {
    setDraft((prev) => ({
      ...prev,
      sources: prev.sources.includes(source)
        ? prev.sources.filter((item) => item !== source)
        : [...prev.sources, source],
    }));
  };

  return (
    <DialogShell
      title={t('自动化下载规则')}
      subtitle={t('按顺序匹配第一条启用的规则；可按域名、后缀、关键词和来源自动设置保存目录、命名模板、分类、优先级、限速、镜像或暂停启动。')}
      icon={<Icon name="sparkles" size={18} />}
      width={780}
      maxHeight="min(90vh, 840px)"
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
            {draft.id ? `${t('编辑规则')} · ${draft.name || draft.id}` : t('新增规则')}
          </div>
          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('规则名称')}</span>
              <input
                className="ldm-input"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                placeholder={t('例如：视频归档')}
              />
            </label>
            <label className="form-field">
              <span>{t('匹配域名（逗号分隔，支持 *.example.com）')}</span>
              <input
                className="ldm-input mono"
                value={draft.domains}
                onChange={(e) => setDraft({ ...draft, domains: e.target.value })}
                placeholder="example.com, *.cdn.example.com"
                spellCheck={false}
              />
            </label>
            <label className="form-field">
              <span>{t('匹配后缀（逗号分隔）')}</span>
              <input
                className="ldm-input mono"
                value={draft.extensions}
                onChange={(e) => setDraft({ ...draft, extensions: e.target.value })}
                placeholder="mp4, zip, iso"
                spellCheck={false}
              />
            </label>
            <label className="form-field">
              <span>{t('URL/文件名关键词（逗号分隔）')}</span>
              <input
                className="ldm-input mono"
                value={draft.keywords}
                onChange={(e) => setDraft({ ...draft, keywords: e.target.value })}
                spellCheck={false}
              />
            </label>
          </div>

          <div className="subscriptions-switches">
            {SOURCES.map((source) => (
              <label key={source} className="switch-label">
                <input
                  type="checkbox"
                  checked={draft.sources.includes(source)}
                  onChange={() => toggleSource(source)}
                />
                <span>{t(RULE_SOURCE_LABELS[source])}</span>
              </label>
            ))}
            <span className="ldm-hint">{t('来源不选＝全部')}</span>
          </div>

          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('保存目录（可为相对子目录；支持 {category} {host} {ext} {date}）')}</span>
              <input
                className="ldm-input mono"
                value={draft.saveDir}
                onChange={(e) => setDraft({ ...draft, saveDir: e.target.value })}
                placeholder="video/{host}/{date}"
                spellCheck={false}
              />
            </label>
            <label className="form-field">
              <span>{t('命名模板（支持 {name} {ext} {host} {date}）')}</span>
              <input
                className="ldm-input mono"
                value={draft.filenameTemplate}
                onChange={(e) => setDraft({ ...draft, filenameTemplate: e.target.value })}
                placeholder="{name}-{date}.{ext}"
                spellCheck={false}
              />
            </label>
            <label className="form-field">
              <span>{t('分类（留空＝自动识别）')}</span>
              <select
                className="ldm-select"
                value={draft.category}
                onChange={(e) => setDraft({ ...draft, category: e.target.value as Draft['category'] })}
              >
                <option value="">{t('自动识别')}</option>
                {(Object.keys(CATEGORY_LABELS) as Category[]).map((value) => (
                  <option key={value} value={value}>
                    {t(CATEGORY_LABELS[value])}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              <span>{t('优先级（留空＝普通）')}</span>
              <select
                className="ldm-select"
                value={draft.priority}
                onChange={(e) => setDraft({ ...draft, priority: e.target.value as Draft['priority'] })}
              >
                <option value="">{t('不修改')}</option>
                {([0, 1, 2] as TaskPriority[]).map((value) => (
                  <option key={value} value={String(value)}>
                    {t(TASK_PRIORITY_LABELS[value])}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              <span>{t('单任务限速（KB/s，留空＝不限）')}</span>
              <input
                className="ldm-input"
                type="number"
                min={0}
                value={draft.speedLimitKb}
                onChange={(e) => setDraft({ ...draft, speedLimitKb: e.target.value })}
              />
            </label>
          </div>
          <label className="form-field">
            <span>{t('备用镜像 URL（每行一个；命中后走 aria2 多源回退）')}</span>
            <textarea
              className="ldm-input mono"
              rows={2}
              value={draft.mirrors}
              onChange={(e) => setDraft({ ...draft, mirrors: e.target.value })}
              placeholder="https://mirror1.example.com/file.zip"
              spellCheck={false}
            />
          </label>
          <div className="subscriptions-switches">
            <label className="switch-label">
              <Switch
                checked={draft.enabled}
                onCheckedChange={(checked) => setDraft({ ...draft, enabled: checked })}
                aria-label={t('启用规则')}
              />
              <span>{t('启用规则')}</span>
            </label>
            <label className="switch-label">
              <Switch
                checked={draft.startPaused}
                onCheckedChange={(checked) => setDraft({ ...draft, startPaused: checked })}
                aria-label={t('创建后暂停')}
              />
              <span>{t('创建后暂停')}</span>
            </label>
          </div>
          <div className="subscriptions-actions">
            <AppButton variant="primary" size="md" icon={<Icon name="check" size={14} />} loading={busy} onClick={() => void save()}>
              {busy ? t('处理中…') : draft.id ? t('保存修改') : t('添加规则')}
            </AppButton>
            {draft.id && (
              <AppButton variant="glass" size="md" onClick={() => setDraft(EMPTY)}>
                {t('取消编辑')}
              </AppButton>
            )}
          </div>
          {message && <div className="ldm-hint subscriptions-msg">{message}</div>}
          {error && <div className="ldm-hint is-error subscriptions-msg">{error}</div>}
        </section>

        <section className="ldm-card subscriptions-card">
          <div className="subscriptions-card-title">{t('命中预览')}</div>
          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('测试 URL')}</span>
              <input
                className="ldm-input mono"
                value={previewUrl}
                onChange={(e) => setPreviewUrl(e.target.value)}
                spellCheck={false}
              />
            </label>
            <label className="form-field">
              <span>{t('来源')}</span>
              <select
                className="ldm-select"
                value={previewSource}
                onChange={(e) => setPreviewSource(e.target.value as RuleSource)}
              >
                {SOURCES.map((source) => (
                  <option key={source} value={source}>
                    {t(RULE_SOURCE_LABELS[source])}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="subscriptions-actions">
            <AppButton variant="glass" size="md" onClick={() => void runPreview()} disabled={busy}>
              {t('预览命中')}
            </AppButton>
            {preview && (
              <span className="ldm-hint">
                {preview.ruleName
                  ? `${t('命中')}：${preview.ruleName}${preview.saveDir ? ` · ${t('目录')} ${preview.saveDir}` : ''}${preview.filename ? ` · ${t('文件名')} ${preview.filename}` : ''}`
                  : t('未命中任何规则')}
              </span>
            )}
          </div>
        </section>

        <section className="ldm-card subscriptions-card">
          <div className="subscriptions-card-title">
            {t('已配置规则')} · {rules.length}
          </div>
          {rules.length === 0 && <div className="ldm-hint">{t('暂无规则')}</div>}
          {rules.map((rule) => (
            <div key={rule.id} className="feed-row">
              <div className="feed-main">
                <div className="feed-name">
                  {rule.name} {rule.enabled ? '' : `（${t('已停用')}）`}
                </div>
                <div className="feed-url mono">
                  {rule.match.domains?.length ? `域名 ${rule.match.domains.join(', ')}` : ''}
                  {rule.match.extensions?.length ? ` · 后缀 ${rule.match.extensions.join(', ')}` : ''}
                  {rule.match.keywords?.length ? ` · 关键词 ${rule.match.keywords.join(', ')}` : ''}
                  {rule.match.sources?.length ? ` · 来源 ${rule.match.sources.join(', ')}` : ''}
                </div>
                <div className="feed-meta">
                  {rule.action.saveDir ? `${t('目录')} ${rule.action.saveDir}` : ''}
                  {rule.action.filenameTemplate ? ` · ${t('模板')} ${rule.action.filenameTemplate}` : ''}
                  {rule.action.category ? ` · ${t(CATEGORY_LABELS[rule.action.category])}` : ''}
                  {rule.action.speedLimitBps ? ` · ${Math.round(rule.action.speedLimitBps / 1024)} KB/s` : ''}
                  {rule.action.startPaused ? ` · ${t('创建后暂停')}` : ''}
                  {rule.action.mirrors?.length ? ` · ${t('镜像')} ${rule.action.mirrors.length}` : ''}
                </div>
              </div>
              <div className="feed-actions">
                <AppButton variant="quiet" size="sm" disabled={busy} onClick={() => setDraft(draftFromRule(rule))}>
                  {t('编辑')}
                </AppButton>
                <AppButton variant="quiet" size="sm" tone="danger" disabled={busy} onClick={() => void remove(rule.id)}>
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