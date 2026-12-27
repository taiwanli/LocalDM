/**
 * Automation workflow model (workflows 3.0).
 * A workflow = trigger + optional conditions + ordered actions.
 * Pure helpers so the store, engine, renderer and smoke tests share one contract.
 */

import type { Category, DownloadTask, TranscodeTarget } from './types';
import { CATEGORY_LABELS } from './types';
import { isTranscodeTarget } from './mediaPresets';

export type WorkflowTriggerKind = 'task_completed' | 'task_failed' | 'schedule' | 'watch_folder';

export const WORKFLOW_TRIGGER_LABELS: Record<WorkflowTriggerKind, string> = {
  task_completed: '任务完成时',
  task_failed: '任务失败时',
  schedule: '定时触发',
  watch_folder: '监听文件夹',
};

export interface WorkflowCondition {
  category?: Category;
  /** Extension with or without leading dot, e.g. ".zip" or "mp4". */
  ext?: string;
  minSizeBytes?: number;
  maxSizeBytes?: number;
  nameContains?: string;
  ruleId?: string;
}

export interface WorkflowSchedule {
  /** Run every N minutes (1–10080). */
  intervalMinutes?: number;
  /** Or run once per day at local HH:mm. */
  atTime?: string;
}

export interface WorkflowWatch {
  dir: string;
  /** Optional regular expression matched against the filename. */
  pattern?: string;
  /** File must be unchanged for this many seconds before firing (default 5). */
  settleSeconds?: number;
}

export type WorkflowAction =
  | { type: 'extract'; destDir?: string }
  | { type: 'transcode'; target: TranscodeTarget }
  | { type: 'copy'; destDir: string; overwrite?: boolean }
  | { type: 'move'; destDir: string; overwrite?: boolean }
  | { type: 'webhook'; event?: string }
  | { type: 'plugin'; pluginId: string }
  | { type: 'notify'; message: string }
  | { type: 'run_command'; command: string; args?: string[]; timeoutMs?: number };

export type WorkflowActionType = WorkflowAction['type'];

export const WORKFLOW_ACTION_LABELS: Record<WorkflowActionType, string> = {
  extract: '解压 ZIP',
  transcode: 'ffmpeg 转码',
  copy: '复制文件',
  move: '移动文件',
  webhook: '发送 Webhook',
  plugin: '调用插件',
  notify: '桌面通知',
  run_command: '运行命令（白名单）',
};

export interface Workflow {
  id: string;
  name: string;
  enabled: boolean;
  trigger: WorkflowTriggerKind;
  conditions: WorkflowCondition;
  schedule?: WorkflowSchedule;
  watch?: WorkflowWatch;
  actions: WorkflowAction[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowEvent {
  kind: WorkflowTriggerKind;
  task?: DownloadTask;
  filePath?: string;
  fileName?: string;
  sizeBytes?: number;
  category?: Category;
  ruleId?: string;
  manual?: boolean;
  at?: string;
}

export interface WorkflowRunStep {
  action: WorkflowActionType;
  label: string;
  status: 'ok' | 'skipped' | 'error';
  detail: string;
  output?: string;
  startedAt: string;
  finishedAt: string;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  workflowName: string;
  trigger: WorkflowTriggerKind;
  triggerLabel: string;
  status: 'success' | 'partial' | 'error';
  manual?: boolean;
  startedAt: string;
  finishedAt: string;
  fileName?: string;
  taskId?: string;
  steps: WorkflowRunStep[];
  error?: string;
}

const TRIGGERS: WorkflowTriggerKind[] = ['task_completed', 'task_failed', 'schedule', 'watch_folder'];
const CATEGORIES: Category[] = ['video', 'music', 'program', 'archive', 'document', 'model', 'torrent', 'other'];
const ACTION_TYPES: WorkflowActionType[] = ['extract', 'transcode', 'copy', 'move', 'webhook', 'plugin', 'notify', 'run_command'];

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function optionalString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLen);
}

function normalizeExt(value: unknown): string | undefined {
  const raw = optionalString(value, 16);
  if (!raw) return undefined;
  const ext = raw.toLowerCase().replace(/^\.+/, '');
  if (!/^[a-z0-9]{1,12}$/.test(ext)) throw new Error(`无效的文件扩展名条件：${raw}`);
  return ext;
}

function normalizeConditions(raw: unknown): WorkflowCondition {
  if (!raw || typeof raw !== 'object') return {};
  const input = raw as Record<string, unknown>;
  const out: WorkflowCondition = {};
  if (typeof input.category === 'string' && (CATEGORIES as string[]).includes(input.category)) {
    out.category = input.category as Category;
  }
  const ext = normalizeExt(input.ext);
  if (ext) out.ext = ext;
  const min = Number(input.minSizeBytes);
  if (Number.isFinite(min) && min > 0) out.minSizeBytes = Math.floor(min);
  const max = Number(input.maxSizeBytes);
  if (Number.isFinite(max) && max > 0) out.maxSizeBytes = Math.floor(max);
  if (out.minSizeBytes && out.maxSizeBytes && out.minSizeBytes > out.maxSizeBytes) {
    throw new Error('条件中的最小大小不能大于最大大小');
  }
  const contains = optionalString(input.nameContains, 200);
  if (contains) out.nameContains = contains;
  const ruleId = optionalString(input.ruleId, 100);
  if (ruleId) out.ruleId = ruleId;
  return out;
}

function normalizeAction(raw: unknown): WorkflowAction {
  if (!raw || typeof raw !== 'object') throw new Error('动作必须是对象');
  const input = raw as Record<string, unknown>;
  const type = String(input.type || '') as WorkflowActionType;
  if (!ACTION_TYPES.includes(type)) throw new Error(`不支持的动作类型：${String(input.type)}`);
  switch (type) {
    case 'extract': {
      const destDir = optionalString(input.destDir, 500);
      return destDir ? { type, destDir } : { type };
    }
    case 'transcode': {
      const target = String(input.target || '');
      if (!isTranscodeTarget(target)) throw new Error(`不支持的转码目标：${target}`);
      return { type, target };
    }
    case 'copy':
    case 'move': {
      const destDir = optionalString(input.destDir, 500);
      if (!destDir) throw new Error(`${type} 动作必须填写目标目录`);
      return input.overwrite === true ? { type, destDir, overwrite: true } : { type, destDir };
    }
    case 'webhook': {
      const event = optionalString(input.event, 40);
      return event ? { type, event } : { type };
    }
    case 'plugin': {
      const pluginId = optionalString(input.pluginId, 100);
      if (!pluginId) throw new Error('plugin 动作必须填写 pluginId');
      return { type, pluginId };
    }
    case 'notify': {
      const message = optionalString(input.message, 500);
      if (!message) throw new Error('notify 动作必须填写通知内容');
      return { type, message };
    }
    case 'run_command': {
      const command = optionalString(input.command, 500);
      if (!command) throw new Error('run_command 动作必须填写命令');
      const args = Array.isArray(input.args)
        ? input.args.filter((item): item is string => typeof item === 'string').map((item) => item.slice(0, 1000)).slice(0, 30)
        : undefined;
      const timeoutRaw = Number(input.timeoutMs);
      const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw >= 1000
        ? Math.min(300000, Math.floor(timeoutRaw))
        : 30000;
      return { type, command, ...(args && args.length ? { args } : {}), timeoutMs };
    }
  }
}

function newWorkflowId(): string {
  return `wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeWorkflow(raw: unknown, nowIso = new Date().toISOString()): Workflow {
  if (!raw || typeof raw !== 'object') throw new Error('工作流必须是 JSON 对象');
  const input = raw as Record<string, unknown>;
  const idRaw = optionalString(input.id, 64);
  const id = idRaw && /^[A-Za-z0-9._-]+$/.test(idRaw) ? idRaw : newWorkflowId();
  const name = optionalString(input.name, 80) || '未命名工作流';
  const triggerRaw = String(input.trigger || 'task_completed') as WorkflowTriggerKind;
  if (!TRIGGERS.includes(triggerRaw)) throw new Error(`不支持的触发器：${String(input.trigger)}`);
  const trigger = triggerRaw;
  const conditions = normalizeConditions(input.conditions);
  if (!Array.isArray(input.actions) || input.actions.length === 0) throw new Error('工作流至少需要一个动作');
  if (input.actions.length > 20) throw new Error('单个工作流最多 20 个动作');
  const actions = input.actions.map(normalizeAction);

  let schedule: WorkflowSchedule | undefined;
  if (trigger === 'schedule') {
    const rawSchedule = (input.schedule && typeof input.schedule === 'object' ? input.schedule : {}) as Record<string, unknown>;
    const intervalRaw = Number(rawSchedule.intervalMinutes);
    const atTime = optionalString(rawSchedule.atTime, 5);
    if (atTime && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(atTime)) throw new Error('定时时间格式应为 HH:mm');
    const intervalMinutes = Number.isFinite(intervalRaw) && intervalRaw >= 1 ? Math.min(10080, Math.floor(intervalRaw)) : undefined;
    if (!atTime && !intervalMinutes) schedule = { intervalMinutes: 60 };
    else schedule = { ...(intervalMinutes ? { intervalMinutes } : {}), ...(atTime ? { atTime } : {}) };
  }

  let watch: WorkflowWatch | undefined;
  if (trigger === 'watch_folder') {
    const rawWatch = (input.watch && typeof input.watch === 'object' ? input.watch : {}) as Record<string, unknown>;
    const dir = optionalString(rawWatch.dir, 500);
    if (!dir) throw new Error('监听文件夹触发器必须填写目录');
    const pattern = optionalString(rawWatch.pattern, 200);
    if (pattern) {
      try {
        new RegExp(pattern);
      } catch (error) {
        throw new Error(`监听文件正则无效：${messageOf(error)}`);
      }
    }
    const settleRaw = Number(rawWatch.settleSeconds);
    const settleSeconds = Number.isFinite(settleRaw) && settleRaw >= 0 ? Math.min(3600, Math.floor(settleRaw)) : 5;
    watch = { dir, ...(pattern ? { pattern } : {}), settleSeconds };
  }

  return {
    id,
    name,
    enabled: input.enabled !== false,
    trigger,
    conditions,
    ...(schedule ? { schedule } : {}),
    ...(watch ? { watch } : {}),
    actions,
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : nowIso,
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : nowIso,
  };
}

export function normalizeWorkflowList(raw: unknown, nowIso = new Date().toISOString()): Workflow[] {
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { workflows?: unknown }).workflows) ? (raw as { workflows: unknown[] }).workflows : [];
  const out: Workflow[] = [];
  const seen = new Set<string>();
  for (const item of list.slice(0, 100)) {
    try {
      const workflow = normalizeWorkflow(item, nowIso);
      let id = workflow.id;
      let suffix = 2;
      while (seen.has(id)) {
        id = `${workflow.id}-${suffix}`;
        suffix += 1;
      }
      seen.add(id);
      out.push({ ...workflow, id });
    } catch {
      /* skip invalid entries on import/load */
    }
  }
  return out;
}

const EXT_CATEGORY_MAP: Record<string, Category> = {
  mp4: 'video', mkv: 'video', avi: 'video', mov: 'video', webm: 'video', flv: 'video', ts: 'video', m4v: 'video', wmv: 'video',
  mp3: 'music', flac: 'music', wav: 'music', m4a: 'music', aac: 'music', ogg: 'music', opus: 'music',
  zip: 'archive', rar: 'archive', '7z': 'archive', tar: 'archive', gz: 'archive', bz2: 'archive', xz: 'archive',
  exe: 'program', msi: 'program', dmg: 'program', pkg: 'program', deb: 'program', apk: 'program',
  pdf: 'document', doc: 'document', docx: 'document', xls: 'document', xlsx: 'document', ppt: 'document', pptx: 'document', txt: 'document', md: 'document',
  safetensors: 'model', gguf: 'model', ckpt: 'model', pt: 'model', pth: 'model', onnx: 'model',
  torrent: 'torrent',
};

export function guessCategoryFromName(fileName: string): Category {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return 'other';
  return EXT_CATEGORY_MAP[fileName.slice(dot + 1).toLowerCase()] || 'other';
}

export function eventFileName(event: WorkflowEvent): string {
  if (event.fileName) return event.fileName;
  if (event.filePath) {
    const parts = event.filePath.split(/[\\/]/).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return event.task?.filename || '';
}

export function eventFileSize(event: WorkflowEvent): number | undefined {
  if (typeof event.sizeBytes === 'number' && Number.isFinite(event.sizeBytes)) return event.sizeBytes;
  if (event.task && typeof event.task.totalBytes === 'number' && event.task.totalBytes > 0) return event.task.totalBytes;
  return undefined;
}

export function eventCategory(event: WorkflowEvent): Category | undefined {
  if (event.category) return event.category;
  if (event.task?.category) return event.task.category;
  const name = eventFileName(event);
  return name ? guessCategoryFromName(name) : undefined;
}

export function workflowMatches(workflow: Workflow, event: WorkflowEvent): boolean {
  if (!workflow.enabled) return false;
  if (workflow.trigger !== event.kind) return false;
  if (workflow.trigger === 'schedule') return true;
  const conditions = workflow.conditions || {};
  const fileName = eventFileName(event);
  const ext = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase() : '';
  if (conditions.ext && ext !== conditions.ext) return false;
  if (conditions.nameContains && !fileName.toLowerCase().includes(conditions.nameContains.toLowerCase())) return false;
  const size = eventFileSize(event);
  if (conditions.minSizeBytes !== undefined && (size === undefined || size < conditions.minSizeBytes)) return false;
  if (conditions.maxSizeBytes !== undefined && (size === undefined || size > conditions.maxSizeBytes)) return false;
  if (conditions.category && eventCategory(event) !== conditions.category) return false;
  const ruleId = event.ruleId ?? event.task?.ruleId;
  if (conditions.ruleId && ruleId !== conditions.ruleId) return false;
  return true;
}

export interface WorkflowTemplateContext {
  workflowId: string;
  workflowName: string;
  trigger: WorkflowTriggerKind;
  taskId?: string;
  filename: string;
  name: string;
  ext: string;
  dir: string;
  filePath: string;
  sizeBytes?: number;
  category?: Category;
  ruleId?: string;
  date: string;
  time: string;
  datetime: string;
}

export function buildWorkflowContext(
  workflow: Pick<Workflow, 'id' | 'name' | 'trigger'>,
  event: WorkflowEvent,
  filePathOverride?: string,
  now = new Date(),
): WorkflowTemplateContext {
  const filePath = filePathOverride || event.filePath || event.task?.savePath || '';
  const filename = fileNameFromPath(filePath) || eventFileName(event);
  const dot = filename.lastIndexOf('.');
  const name = dot > 0 ? filename.slice(0, dot) : filename;
  const ext = dot > 0 ? filename.slice(dot + 1).toLowerCase() : '';
  const dir = dirNameFromPath(filePath);
  const pad = (value: number): string => String(value).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  const size = eventFileSize(event);
  const category = eventCategory(event);
  const ruleId = event.ruleId ?? event.task?.ruleId;
  return {
    workflowId: workflow.id,
    workflowName: workflow.name,
    trigger: workflow.trigger,
    ...(event.task?.id ? { taskId: event.task.id } : {}),
    filename,
    name,
    ext,
    dir,
    filePath,
    ...(size !== undefined ? { sizeBytes: size } : {}),
    ...(category ? { category } : {}),
    ...(ruleId ? { ruleId } : {}),
    date,
    time,
    datetime: `${date} ${time}`,
  };
}

function fileNameFromPath(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

function dirNameFromPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const index = normalized.lastIndexOf('/');
  return index > 0 ? filePath.slice(0, index).replace(/\//g, filePath.includes('\\') ? '\\' : '/') : '';
}

/** Replace {name} {ext} {filename} {dir} {date} {time} {datetime} {taskId} {workflow} {category} {ruleId} placeholders. */
export function renderWorkflowTemplate(template: string, ctx: WorkflowTemplateContext): string {
  return String(template || '').replace(/\{([a-zA-Z]+)\}/g, (whole, key: string) => {
    switch (key) {
      case 'name':
        return ctx.name;
      case 'ext':
        return ctx.ext;
      case 'filename':
        return ctx.filename;
      case 'dir':
        return ctx.dir;
      case 'date':
        return ctx.date;
      case 'time':
        return ctx.time;
      case 'datetime':
        return ctx.datetime;
      case 'taskId':
        return ctx.taskId || '';
      case 'workflow':
        return ctx.workflowName;
      case 'category':
        return ctx.category ? CATEGORY_LABELS[ctx.category] : '';
      case 'ruleId':
        return ctx.ruleId || '';
      default:
        return whole;
    }
  });
}

export function exportedWorkflowJson(workflows: Workflow[]): string {
  return JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), workflows }, null, 2);
}

export function parseWorkflowImport(text: string): Workflow[] {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(`工作流 JSON 解析失败：${messageOf(error)}`);
  }
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { workflows?: unknown }).workflows)
      ? (raw as { workflows: unknown[] }).workflows
      : null;
  if (!list) throw new Error('JSON 中找不到 workflows 数组');
  if (list.length === 0) throw new Error('没有可导入的工作流');
  if (list.length > 100) throw new Error('一次最多导入 100 个工作流');
  const out: Workflow[] = [];
  for (let i = 0; i < list.length; i += 1) {
    try {
      out.push(normalizeWorkflow(list[i]));
    } catch (error) {
      throw new Error(`第 ${i + 1} 个工作流无效：${messageOf(error)}`);
    }
  }
  return out;
}