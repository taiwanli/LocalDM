import { useCallback, useEffect, useState } from 'react';
import { Switch } from 'glisse';
import type { Category, TranscodeTarget } from '@shared/types';
import { CATEGORY_LABELS } from '@shared/types';
import { TRANSCODE_PRESETS } from '@shared/mediaPresets';
import {
  WORKFLOW_ACTION_LABELS,
  WORKFLOW_TRIGGER_LABELS,
  type Workflow,
  type WorkflowAction,
  type WorkflowActionType,
  type WorkflowRun,
  type WorkflowTriggerKind,
} from '@shared/workflows';
import type { PluginInfo } from '@shared/ipc';
import { t } from '../i18n';
import { DialogShell } from './ui/DialogShell';
import { AppButton } from './ui/AppButton';
import { Icon } from './ui/Icon';

interface Props {
  onClose: () => void;
  onShowNotice?: (text: string, error?: boolean) => void;
}

type Tab = 'list' | 'edit' | 'history';

interface ActionDraft {
  type: WorkflowActionType;
  destDir: string;
  target: TranscodeTarget;
  overwrite: boolean;
  event: string;
  pluginId: string;
  message: string;
  command: string;
  argsText: string;
  timeoutMs: number;
}

interface Draft {
  id?: string;
  name: string;
  enabled: boolean;
  trigger: WorkflowTriggerKind;
  category: '' | Category;
  ext: string;
  nameContains: string;
  minKb: string;
  maxKb: string;
  intervalMinutes: string;
  atTime: string;
  watchDir: string;
  watchPattern: string;
  settleSeconds: string;
  actions: ActionDraft[];
}

const TRIGGERS: WorkflowTriggerKind[] = ['task_completed', 'task_failed', 'schedule', 'watch_folder'];
const ACTION_TYPES: WorkflowActionType[] = [
  'extract',
  'transcode',
  'copy',
  'move',
  'webhook',
  'plugin',
  'notify',
  'run_command',
];

function emptyAction(type: WorkflowActionType = 'notify'): ActionDraft {
  return {
    type,
    destDir: '',
    target: 'mp4',
    overwrite: false,
    event: '',
    pluginId: '',
    message: '文件 {filename} 已处理',
    command: '',
    argsText: '',
    timeoutMs: 30000,
  };
}

function emptyDraft(): Draft {
  return {
    name: '',
    enabled: true,
    trigger: 'task_completed',
    category: '',
    ext: '',
    nameContains: '',
    minKb: '',
    maxKb: '',
    intervalMinutes: '60',
    atTime: '',
    watchDir: '',
    watchPattern: '',
    settleSeconds: '5',
    actions: [emptyAction('notify')],
  };
}

function actionToDraft(action: WorkflowAction): ActionDraft {
  const base = emptyAction(action.type);
  if (action.type === 'extract') base.destDir = action.destDir || '';
  else if (action.type === 'transcode') base.target = action.target;
  else if (action.type === 'copy' || action.type === 'move') {
    base.destDir = action.destDir;
    base.overwrite = action.overwrite === true;
  } else if (action.type === 'webhook') base.event = action.event || '';
  else if (action.type === 'plugin') base.pluginId = action.pluginId;
  else if (action.type === 'notify') base.message = action.message;
  else if (action.type === 'run_command') {
    base.command = action.command;
    base.argsText = (action.args || []).join('\n');
    base.timeoutMs = action.timeoutMs || 30000;
  }
  return base;
}

function draftToAction(action: ActionDraft): WorkflowAction {
  switch (action.type) {
    case 'extract':
      return action.destDir.trim() ? { type: 'extract', destDir: action.destDir.trim() } : { type: 'extract' };
    case 'transcode':
      return { type: 'transcode', target: action.target };
    case 'copy':
      return {
        type: 'copy',
        destDir: action.destDir.trim(),
        ...(action.overwrite ? { overwrite: true } : {}),
      };
    case 'move':
      return {
        type: 'move',
        destDir: action.destDir.trim(),
        ...(action.overwrite ? { overwrite: true } : {}),
      };
    case 'webhook':
      return action.event.trim() ? { type: 'webhook', event: action.event.trim() } : { type: 'webhook' };
    case 'plugin':
      return { type: 'plugin', pluginId: action.pluginId.trim() };
    case 'notify':
      return { type: 'notify', message: action.message.trim() };
    case 'run_command': {
      const args = action.argsText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      return {
        type: 'run_command',
        command: action.command.trim(),
        ...(args.length ? { args } : {}),
        timeoutMs: Math.max(1000, Math.min(300000, Number(action.timeoutMs) || 30000)),
      };
    }
  }
}

function draftFromWorkflow(workflow: Workflow): Draft {
  return {
    id: workflow.id,
    name: workflow.name,
    enabled: workflow.enabled,
    trigger: workflow.trigger,
    category: workflow.conditions.category || '',
    ext: workflow.conditions.ext || '',
    nameContains: workflow.conditions.nameContains || '',
    minKb: workflow.conditions.minSizeBytes ? String(Math.round(workflow.conditions.minSizeBytes / 1024)) : '',
    maxKb: workflow.conditions.maxSizeBytes ? String(Math.round(workflow.conditions.maxSizeBytes / 1024)) : '',
    intervalMinutes: workflow.schedule?.intervalMinutes ? String(workflow.schedule.intervalMinutes) : '',
    atTime: workflow.schedule?.atTime || '',
    watchDir: workflow.watch?.dir || '',
    watchPattern: workflow.watch?.pattern || '',
    settleSeconds: workflow.watch?.settleSeconds != null ? String(workflow.watch.settleSeconds) : '5',
    actions: workflow.actions.map(actionToDraft),
  };
}

function draftPayload(draft: Draft): Partial<Workflow> & Record<string, unknown> {
  const minKb = Number(draft.minKb);
  const maxKb = Number(draft.maxKb);
  const conditions: Record<string, unknown> = {};
  if (draft.category) conditions.category = draft.category;
  if (draft.ext.trim()) conditions.ext = draft.ext.trim();
  if (draft.nameContains.trim()) conditions.nameContains = draft.nameContains.trim();
  if (Number.isFinite(minKb) && minKb > 0) conditions.minSizeBytes = Math.round(minKb * 1024);
  if (Number.isFinite(maxKb) && maxKb > 0) conditions.maxSizeBytes = Math.round(maxKb * 1024);
  const payload: Partial<Workflow> & Record<string, unknown> = {
    ...(draft.id ? { id: draft.id } : {}),
    name: draft.name.trim(),
    enabled: draft.enabled,
    trigger: draft.trigger,
    conditions,
    actions: draft.actions.map(draftToAction),
  };
  if (draft.trigger === 'schedule') {
    payload.schedule = {
      ...(draft.intervalMinutes.trim() ? { intervalMinutes: Number(draft.intervalMinutes) } : {}),
      ...(draft.atTime.trim() ? { atTime: draft.atTime.trim() } : {}),
    };
  }
  if (draft.trigger === 'watch_folder') {
    payload.watch = {
      dir: draft.watchDir.trim(),
      ...(draft.watchPattern.trim() ? { pattern: draft.watchPattern.trim() } : {}),
      settleSeconds: Number(draft.settleSeconds) || 5,
    };
  }
  return payload;
}

function formatTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleString();
}

export function WorkflowsDialog({ onClose, onShowNotice }: Props) {
  const [tab, setTab] = useState<Tab>('list');
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async (): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge) return;
    try {
      const [list, runList] = await Promise.all([
        bridge.listWorkflows(),
        bridge.listWorkflowRuns(),
      ]);
      setWorkflows(list);
      setRuns(runList);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void reload();
    void window.localdm
      ?.listPlugins()
      .then((list) => setPlugins(list))
      .catch(() => undefined);
  }, [reload]);

  const startCreate = (): void => {
    setDraft(emptyDraft());
    setError(null);
    setMessage(null);
    setTab('edit');
  };

  const startEdit = (workflow: Workflow): void => {
    setDraft(draftFromWorkflow(workflow));
    setError(null);
    setMessage(null);
    setTab('edit');
  };

  const save = async (): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    if (!draft.name.trim()) {
      setError(t('请填写工作流名称'));
      return;
    }
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await bridge.saveWorkflow(draftPayload(draft));
      setWorkflows(result.workflows);
      setDraft(emptyDraft());
      setMessage(t('工作流已保存'));
      onShowNotice?.(t('工作流已保存'));
      setTab('list');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (workflow: Workflow, enabled: boolean): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    setBusy(true);
    setError(null);
    try {
      const list = await bridge.setWorkflowEnabled(workflow.id, enabled);
      setWorkflows(list);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (workflow: Workflow): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    if (!window.confirm(`${t('删除工作流')}「${workflow.name}」？`)) return;
    setBusy(true);
    setError(null);
    try {
      await bridge.removeWorkflow(workflow.id);
      await reload();
      setMessage(t('工作流已删除'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const testRun = async (workflow: Workflow): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const run = await bridge.testWorkflow(workflow.id);
      await reload();
      const summary = run.steps.map((step) => `${step.label}:${step.status}`).join(' · ');
      const text = `${t('试运行')} ${run.status === 'success' ? t('成功') : run.status === 'partial' ? t('部分完成') : t('失败')} · ${summary}${run.error ? ` · ${run.error}` : ''}`;
      setMessage(text);
      onShowNotice?.(text, run.status === 'error');
    } catch (err: unknown) {
      const text = err instanceof Error ? err.message : String(err);
      setError(text);
      onShowNotice?.(text, true);
    } finally {
      setBusy(false);
    }
  };

  const importWorkflows = async (): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await bridge.importWorkflows();
      if (result) {
        setWorkflows(result.workflows);
        setMessage(`${t('已导入')} ${result.imported} ${t('个工作流')}`);
        await reload();
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const exportWorkflows = async (): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    setBusy(true);
    setError(null);
    try {
      const path = await bridge.exportWorkflows();
      if (path) setMessage(`${t('已导出')}：${path}`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const updateAction = (index: number, patch: Partial<ActionDraft>): void => {
    setDraft((prev) => ({
      ...prev,
      actions: prev.actions.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    }));
  };

  return (
    <DialogShell
      title={t('自动化工作流')}
      subtitle={t('触发器、条件与动作自由组合：完成/失败时、定时或监听文件夹；支持解压、转码、复制/移动、Webhook、插件、通知与白名单命令。')}
      icon={<Icon name="sparkles" size={18} />}
      width={860}
      maxHeight="min(90vh, 840px)"
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <AppButton variant="glass" size="md" onClick={onClose} disabled={busy}>
            {t('关闭')}
          </AppButton>
          {tab === 'list' && (
            <>
              <AppButton
                variant="glass"
                size="md"
                icon={<Icon name="copy" size={14} />}
                disabled={busy}
                onClick={() => void importWorkflows()}
              >
                {t('导入')}
              </AppButton>
              <AppButton
                variant="glass"
                size="md"
                icon={<Icon name="download" size={14} />}
                disabled={busy}
                onClick={() => void exportWorkflows()}
              >
                {t('导出')}
              </AppButton>
              <AppButton
                variant="primary"
                size="md"
                icon={<Icon name="add" size={14} />}
                disabled={busy}
                onClick={startCreate}
              >
                {t('新建工作流')}
              </AppButton>
            </>
          )}
          {tab === 'edit' && (
            <>
              <AppButton variant="glass" size="md" disabled={busy} onClick={() => setTab('list')}>
                {t('返回列表')}
              </AppButton>
              <AppButton
                variant="primary"
                size="md"
                icon={<Icon name="check" size={14} />}
                loading={busy}
                onClick={() => void save()}
              >
                {t('保存工作流')}
              </AppButton>
            </>
          )}
        </>
      }
    >
      <div className="wf-panel">
        <div className="wf-tabs">
          <button type="button" className={`wf-tab${tab === 'list' ? ' is-active' : ''}`} onClick={() => setTab('list')}>
            {t('工作流')} · {workflows.length}
          </button>
          <button type="button" className={`wf-tab${tab === 'history' ? ' is-active' : ''}`} onClick={() => setTab('history')}>
            {t('运行历史')} · {runs.length}
          </button>
          {tab === 'edit' && (
            <span className="wf-tab is-active">{draft.id ? `${t('编辑')} · ${draft.name || draft.id}` : t('新建工作流')}</span>
          )}
        </div>

        {message && <div className="ldm-hint wf-msg">{message}</div>}
        {error && <div className="ldm-hint is-error wf-msg">{error}</div>}

        {tab === 'list' && (
          <div className="wf-list">
            {workflows.length === 0 && (
              <div className="wf-empty ldm-card">
                {t('还没有工作流。点击「新建工作流」创建第一条自动化规则，或导入 JSON。')}
              </div>
            )}
            {workflows.map((workflow) => (
              <div key={workflow.id} className={`wf-card ldm-card${workflow.enabled ? '' : ' is-disabled'}`}>
                <div className="wf-card-head">
                  <div className="wf-card-title-wrap">
                    <span className="wf-card-name">{workflow.name}</span>
                    <span className="wf-badge">{t(WORKFLOW_TRIGGER_LABELS[workflow.trigger])}</span>
                    <span className="wf-card-meta">
                      {workflow.actions.map((a) => t(WORKFLOW_ACTION_LABELS[a.type])).join(' → ')}
                    </span>
                  </div>
                  <div className="wf-card-actions">
                    <Switch
                      checked={workflow.enabled}
                      disabled={busy}
                      aria-label={t('启用工作流')}
                      onCheckedChange={(checked) => void toggle(workflow, checked)}
                    />
                    <AppButton variant="quiet" size="sm" disabled={busy} onClick={() => startEdit(workflow)}>
                      {t('编辑')}
                    </AppButton>
                    <AppButton variant="quiet" size="sm" disabled={busy} onClick={() => void testRun(workflow)}>
                      {t('试运行')}
                    </AppButton>
                    <AppButton variant="quiet" size="sm" tone="danger" disabled={busy} onClick={() => void remove(workflow)}>
                      {t('删除')}
                    </AppButton>
                  </div>
                </div>
                <div className="wf-card-detail">
                  {describeConditions(workflow)}
                  {workflow.trigger === 'schedule' && workflow.schedule
                    ? ` · ${workflow.schedule.atTime ? `${t('每天')} ${workflow.schedule.atTime}` : `${t('每')} ${workflow.schedule.intervalMinutes || 60} ${t('分钟')}`}`
                    : ''}
                  {workflow.trigger === 'watch_folder' && workflow.watch
                    ? ` · ${t('监听')} ${workflow.watch.dir}${workflow.watch.pattern ? ` (${workflow.watch.pattern})` : ''}`
                    : ''}
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === 'history' && (
          <div className="wf-runs">
            {runs.length === 0 && <div className="wf-empty ldm-card">{t('暂无运行记录')}</div>}
            {runs.slice(0, 40).map((run) => (
              <div key={run.id} className={`wf-run ldm-card is-${run.status}`}>
                <div className="wf-run-head">
                  <span className="wf-card-name">{run.workflowName}</span>
                  <span className={`wf-run-status is-${run.status}`}>
                    {run.status === 'success' ? t('成功') : run.status === 'partial' ? t('部分完成') : t('失败')}
                  </span>
                  <span className="wf-card-meta">
                    {run.triggerLabel}
                    {run.manual ? ` · ${t('试运行')}` : ''} · {formatTime(run.startedAt)}
                    {run.fileName ? ` · ${run.fileName}` : ''}
                  </span>
                </div>
                {run.steps.length > 0 && (
                  <div className="wf-run-steps">
                    {run.steps.map((step, index) => (
                      <div key={index} className={`wf-step is-${step.status}`}>
                        <span className="wf-step-name">
                          {step.label} · {step.status === 'ok' ? t('完成') : step.status === 'skipped' ? t('跳过') : t('失败')}
                        </span>
                        <span className="wf-step-detail">{step.detail}</span>
                      </div>
                    ))}
                  </div>
                )}
                {run.error && <div className="wf-run-error">{run.error}</div>}
              </div>
            ))}
          </div>
        )}

        {tab === 'edit' && (
          <div className="wf-editor">
            <section className="ldm-card wf-section">
              <div className="wf-section-title">{t('基本信息')}</div>
              <div className="form-grid-2">
                <label className="form-field">
                  <span>{t('名称')}</span>
                  <input
                    className="ldm-input"
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                    placeholder={t('例如：视频下载后转 720p')}
                  />
                </label>
                <label className="form-field">
                  <span>{t('触发器')}</span>
                  <select
                    className="ldm-select"
                    value={draft.trigger}
                    onChange={(e) => setDraft({ ...draft, trigger: e.target.value as WorkflowTriggerKind })}
                  >
                    {TRIGGERS.map((trigger) => (
                      <option key={trigger} value={trigger}>
                        {t(WORKFLOW_TRIGGER_LABELS[trigger])}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="switch-label">
                <Switch
                  checked={draft.enabled}
                  onCheckedChange={(checked) => setDraft({ ...draft, enabled: checked })}
                  aria-label={t('启用工作流')}
                />
                <span>{t('启用工作流')}</span>
              </label>

              {draft.trigger === 'schedule' && (
                <div className="form-grid-2">
                  <label className="form-field">
                    <span>{t('间隔分钟（1–10080，与每日时间二选一）')}</span>
                    <input
                      className="ldm-input"
                      type="number"
                      min={1}
                      max={10080}
                      value={draft.intervalMinutes}
                      onChange={(e) => setDraft({ ...draft, intervalMinutes: e.target.value })}
                    />
                  </label>
                  <label className="form-field">
                    <span>{t('每日时间（HH:mm，留空则按间隔）')}</span>
                    <input
                      className="ldm-input"
                      value={draft.atTime}
                      onChange={(e) => setDraft({ ...draft, atTime: e.target.value })}
                      placeholder="08:30"
                    />
                  </label>
                </div>
              )}

              {draft.trigger === 'watch_folder' && (
                <div className="form-grid-2">
                  <label className="form-field">
                    <span>{t('监听目录')}</span>
                    <input
                      className="ldm-input mono"
                      value={draft.watchDir}
                      onChange={(e) => setDraft({ ...draft, watchDir: e.target.value })}
                      placeholder="D:\\Inbox"
                    />
                  </label>
                  <label className="form-field">
                    <span>{t('文件名正则（可选）')}</span>
                    <input
                      className="ldm-input mono"
                      value={draft.watchPattern}
                      onChange={(e) => setDraft({ ...draft, watchPattern: e.target.value })}
                      placeholder="\\.(zip|mp4)$"
                    />
                  </label>
                  <label className="form-field">
                    <span>{t('文件稳定秒数（默认 5）')}</span>
                    <input
                      className="ldm-input"
                      type="number"
                      min={0}
                      max={3600}
                      value={draft.settleSeconds}
                      onChange={(e) => setDraft({ ...draft, settleSeconds: e.target.value })}
                    />
                  </label>
                </div>
              )}
            </section>

            <section className="ldm-card wf-section">
              <div className="wf-section-title">{t('过滤条件（全部留空＝匹配所有）')}</div>
              <div className="form-grid-2">
                <label className="form-field">
                  <span>{t('分类')}</span>
                  <select
                    className="ldm-select"
                    value={draft.category}
                    onChange={(e) => setDraft({ ...draft, category: e.target.value as '' | Category })}
                  >
                    <option value="">{t('任意分类')}</option>
                    {(Object.keys(CATEGORY_LABELS) as Category[]).map((cat) => (
                      <option key={cat} value={cat}>
                        {CATEGORY_LABELS[cat]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="form-field">
                  <span>{t('扩展名（如 mp4、zip，不带点）')}</span>
                  <input
                    className="ldm-input"
                    value={draft.ext}
                    onChange={(e) => setDraft({ ...draft, ext: e.target.value })}
                  />
                </label>
                <label className="form-field">
                  <span>{t('文件名包含')}</span>
                  <input
                    className="ldm-input"
                    value={draft.nameContains}
                    onChange={(e) => setDraft({ ...draft, nameContains: e.target.value })}
                  />
                </label>
                <div className="form-grid-2 wf-size-grid">
                  <label className="form-field">
                    <span>{t('最小大小（KB）')}</span>
                    <input
                      className="ldm-input"
                      type="number"
                      min={0}
                      value={draft.minKb}
                      onChange={(e) => setDraft({ ...draft, minKb: e.target.value })}
                    />
                  </label>
                  <label className="form-field">
                    <span>{t('最大大小（KB）')}</span>
                    <input
                      className="ldm-input"
                      type="number"
                      min={0}
                      value={draft.maxKb}
                      onChange={(e) => setDraft({ ...draft, maxKb: e.target.value })}
                    />
                  </label>
                </div>
              </div>
            </section>

            <section className="ldm-card wf-section">
              <div className="wf-section-head">
                <div className="wf-section-title">{t('动作（按顺序执行，最多 20 个）')}</div>
                <AppButton
                  variant="quiet"
                  size="sm"
                  icon={<Icon name="add" size={13} />}
                  disabled={draft.actions.length >= 20}
                  onClick={() => setDraft({ ...draft, actions: [...draft.actions, emptyAction('notify')] })}
                >
                  {t('添加动作')}
                </AppButton>
              </div>
              {draft.actions.map((action, index) => (
                <div key={index} className="wf-action">
                  <div className="wf-action-head">
                    <span className="wf-action-index">{index + 1}</span>
                    <select
                      className="ldm-select wf-action-type"
                      value={action.type}
                      onChange={(e) => {
                        const nextType = e.target.value as WorkflowActionType;
                        setDraft((prev) => ({
                          ...prev,
                          actions: prev.actions.map((item, i) =>
                            i === index ? { ...emptyAction(nextType), pluginId: item.pluginId } : item,
                          ),
                        }));
                      }}
                    >
                      {ACTION_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {t(WORKFLOW_ACTION_LABELS[type])}
                        </option>
                      ))}
                    </select>
                    <AppButton
                      variant="quiet"
                      size="sm"
                      tone="danger"
                      disabled={draft.actions.length <= 1}
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          actions: prev.actions.filter((_, i) => i !== index),
                        }))
                      }
                    >
                      {t('移除')}
                    </AppButton>
                  </div>

                  {action.type === 'extract' && (
                    <label className="form-field">
                      <span>{t('解压目标目录（可选，留空＝同目录新建文件夹）')}</span>
                      <input
                        className="ldm-input mono"
                        value={action.destDir}
                        onChange={(e) => updateAction(index, { destDir: e.target.value })}
                      />
                    </label>
                  )}
                  {action.type === 'transcode' && (
                    <label className="form-field">
                      <span>{t('转码预设')}</span>
                      <select
                        className="ldm-select"
                        value={action.target}
                        onChange={(e) => updateAction(index, { target: e.target.value as TranscodeTarget })}
                      >
                        {TRANSCODE_PRESETS.map((preset) => (
                          <option key={preset.target} value={preset.target}>
                            {preset.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {(action.type === 'copy' || action.type === 'move') && (
                    <>
                      <label className="form-field">
                        <span>{t('目标目录')}</span>
                        <input
                          className="ldm-input mono"
                          value={action.destDir}
                          onChange={(e) => updateAction(index, { destDir: e.target.value })}
                        />
                      </label>
                      <label className="switch-label">
                        <Switch
                          checked={action.overwrite}
                          onCheckedChange={(checked) => updateAction(index, { overwrite: checked })}
                          aria-label={t('目标已存在时覆盖')}
                        />
                        <span>{t('目标已存在时覆盖')}</span>
                      </label>
                    </>
                  )}
                  {action.type === 'webhook' && (
                    <label className="form-field">
                      <span>{t('事件名（可选，默认使用触发类型）')}</span>
                      <input
                        className="ldm-input"
                        value={action.event}
                        onChange={(e) => updateAction(index, { event: e.target.value })}
                      />
                    </label>
                  )}
                  {action.type === 'plugin' && (
                    <label className="form-field">
                      <span>{t('插件 ID（需在 manifest 中声明 onWorkflow 钩子）')}</span>
                      <input
                        className="ldm-input mono"
                        list="wf-plugin-ids"
                        value={action.pluginId}
                        onChange={(e) => updateAction(index, { pluginId: e.target.value })}
                      />
                    </label>
                  )}
                  {action.type === 'notify' && (
                    <label className="form-field">
                      <span>{t('通知内容（可用模板变量：{name} {ext} {filename} {dir} {date} {time} {taskId} {workflow}）')}</span>
                      <input
                        className="ldm-input"
                        value={action.message}
                        onChange={(e) => updateAction(index, { message: e.target.value })}
                      />
                    </label>
                  )}
                  {action.type === 'run_command' && (
                    <>
                      <label className="form-field">
                        <span>{t('可执行文件路径（必须与设置中的工作流命令白名单完全一致）')}</span>
                        <input
                          className="ldm-input mono"
                          value={action.command}
                          onChange={(e) => updateAction(index, { command: e.target.value })}
                        />
                      </label>
                      <label className="form-field">
                        <span>{t('参数（每行一个）')}</span>
                        <textarea
                          className="ldm-input mono wf-args"
                          rows={3}
                          value={action.argsText}
                          onChange={(e) => updateAction(index, { argsText: e.target.value })}
                        />
                      </label>
                      <label className="form-field">
                        <span>{t('超时毫秒（1000–300000）')}</span>
                        <input
                          className="ldm-input"
                          type="number"
                          min={1000}
                          max={300000}
                          value={action.timeoutMs}
                          onChange={(e) => updateAction(index, { timeoutMs: Number(e.target.value) || 30000 })}
                        />
                      </label>
                    </>
                  )}
                </div>
              ))}
              <datalist id="wf-plugin-ids">
                {plugins.filter((plugin) => plugin.hooks.includes('onWorkflow')).map((plugin) => (
                  <option key={plugin.id} value={plugin.id}>
                    {plugin.name}
                  </option>
                ))}
              </datalist>
              <p className="wf-tip">
                {t('模板变量：{name} 文件名（不含扩展名）、{ext} 扩展名、{filename} 完整文件名、{dir} 所在目录、{date} {time} {datetime}、{taskId}、{workflow}、{category}、{ruleId}。')}
              </p>
            </section>
          </div>
        )}
      </div>
    </DialogShell>
  );
}

function describeConditions(workflow: Workflow): string {
  const parts: string[] = [];
  const c = workflow.conditions;
  if (c.category) parts.push(`${t('分类')} ${CATEGORY_LABELS[c.category] || c.category}`);
  if (c.ext) parts.push(`.${c.ext}`);
  if (c.nameContains) parts.push(`“${c.nameContains}”`);
  if (c.minSizeBytes) parts.push(`≥ ${Math.round(c.minSizeBytes / 1024)} KB`);
  if (c.maxSizeBytes) parts.push(`≤ ${Math.round(c.maxSizeBytes / 1024)} KB`);
  if (c.ruleId) parts.push(`rule ${c.ruleId}`);
  return parts.length ? `${t('条件')}：${parts.join(' · ')}` : t('无过滤条件');
}