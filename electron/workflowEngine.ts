/**
 * Workflow automation engine (workflows 3.0).
 * Pure Node (no Electron imports) so smoke tests can run real workflows
 * against temp folders, fake webhooks and a fake plugin runner.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { AppSettings, DownloadTask, TranscodeTarget } from '../shared/types';
import {
  WORKFLOW_ACTION_LABELS,
  WORKFLOW_TRIGGER_LABELS,
  buildWorkflowContext,
  eventFileName,
  guessCategoryFromName,
  renderWorkflowTemplate,
  workflowMatches,
  type Workflow,
  type WorkflowAction,
  type WorkflowEvent,
  type WorkflowRun,
  type WorkflowRunStep,
} from '../shared/workflows';
import { isTranscodeTarget } from '../shared/mediaPresets';
import { extractZip, isSupportedArchive, transcodeFile, canTranscode } from './engine/postProcess';
import { isValidWebhookUrl, signWebhookBody } from './webhook';
import { uniqueFilename } from '../shared/url';
import type { WorkflowRuntimeState, WorkflowStore } from './workflowStore';

export interface WorkflowPluginRunner {
  runWorkflowHook: (
    pluginId: string,
    data: Record<string, unknown>,
  ) => Promise<{ pluginId: string; notices: string[]; logs: string[] }>;
}

export interface WorkflowEngineDeps {
  store: WorkflowStore;
  getSettings: () => AppSettings;
  ffmpegPath: () => string;
  notify?: (title: string, body: string) => void;
  pluginManager?: WorkflowPluginRunner;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

const MAX_LISTED_FILES = 500;
const MAX_COMMAND_OUTPUT = 64 * 1024;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultNotify(title: string, body: string): void {
  console.log(`[workflow:notify] ${title}: ${body}`);
}

function normalizeCommandId(value: string): string {
  const resolved = path.resolve(value.trim());
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isCommandWhitelisted(command: string, whitelistSetting: string): boolean {
  const allowed = String(whitelistSetting || '')
    .split(/[\r\n;]+/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!allowed.length) return false;
  const target = normalizeCommandId(command);
  return allowed.some((entry) => normalizeCommandId(entry) === target);
}

function runCommand(
  command: string,
  args: string[],
  timeoutMs: number,
): Promise<{ code: number; output: string }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let output = '';
    let child: ReturnType<typeof spawn>;
    const finish = (error: Error | null, result?: { code: number; output: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result || { code: 0, output: '' });
    };
    try {
      child = spawn(command, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(new Error(`命令启动失败：${messageOf(error)}`));
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish(new Error(`命令执行超时（${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);
    timer.unref?.();
    const collect = (chunk: Buffer): void => {
      if (output.length < MAX_COMMAND_OUTPUT) output += chunk.toString('utf8');
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    child.on('error', (error) => finish(new Error(`命令启动失败：${error.message}`)));
    child.on('close', (code) => {
      const exitCode = typeof code === 'number' ? code : -1;
      if (exitCode === 0) finish(null, { code: 0, output: output.trim().slice(0, 400) });
      else finish(new Error(`命令退出码 ${exitCode}${output.trim() ? `：${output.trim().slice(-300)}` : ''}`));
    });
  });
}

export class WorkflowEngine {
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(private readonly deps: WorkflowEngineDeps) {}

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  private settings(): AppSettings {
    return this.deps.getSettings();
  }

  /** Start periodic schedule + folder watcher ticks (every 15 seconds). */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick().catch((error) => console.error('[workflow] tick failed:', messageOf(error)));
    }, 15_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One scheduler pass: due timed workflows + new settled files in watch folders. */
  async tick(): Promise<WorkflowRun[]> {
    if (this.ticking) return [];
    if (!this.settings().workflowsEnabled) return [];
    this.ticking = true;
    try {
      const runs: WorkflowRun[] = [];
      runs.push(...(await this.runDueSchedules()));
      runs.push(...(await this.scanWatchFolders()));
      return runs;
    } finally {
      this.ticking = false;
    }
  }

  /** Entry point for task lifecycle hooks (completed/failed). */
  async handleTaskEvent(task: DownloadTask, kind: 'task_completed' | 'task_failed'): Promise<WorkflowRun[]> {
    if (!this.settings().workflowsEnabled) return [];
    return this.handleEvent({
      kind,
      task,
      filePath: task.savePath,
      fileName: task.filename,
      sizeBytes: task.totalBytes > 0 ? task.totalBytes : task.doneBytes,
    });
  }

  async handleEvent(event: WorkflowEvent): Promise<WorkflowRun[]> {
    const workflows = this.deps.store.list();
    const runs: WorkflowRun[] = [];
    for (const workflow of workflows) {
      if (!workflowMatches(workflow, event)) continue;
      try {
        runs.push(await this.executeWorkflow(workflow, event, false));
      } catch (error) {
        console.error(`[workflow] ${workflow.id} failed:`, messageOf(error));
      }
    }
    return runs;
  }

  /** Manual test run: uses a synthetic context and bypasses disabled/condition checks. */
  async testRun(workflowId: string): Promise<WorkflowRun> {
    const workflow = this.deps.store.list().find((item) => item.id === workflowId);
    if (!workflow) throw new Error(`工作流不存在：${workflowId}`);
    const settings = this.settings();
    const syntheticPath = path.join(settings.downloadDir || process.cwd(), 'workflow-test-file.bin');
    const event: WorkflowEvent = {
      kind: workflow.trigger,
      manual: true,
      filePath: syntheticPath,
      fileName: path.basename(syntheticPath),
      sizeBytes: 1024,
      category: 'other',
    };
    return this.executeWorkflow(workflow, event, true);
  }

  private async executeWorkflow(
    workflow: Workflow,
    event: WorkflowEvent,
    manual: boolean,
  ): Promise<WorkflowRun> {
    const startedAt = this.now().toISOString();
    const settings = this.settings();
    const steps: WorkflowRunStep[] = [];
    let currentFile = event.filePath || event.task?.savePath || '';
    let failed = false;
    let lastError = '';
    for (let index = 0; index < workflow.actions.length; index += 1) {
      const action = workflow.actions[index];
      const stepStarted = this.now().toISOString();
      if (failed) {
        steps.push({
          action: action.type,
          label: WORKFLOW_ACTION_LABELS[action.type],
          status: 'skipped',
          detail: '前一步失败，已跳过',
          startedAt: stepStarted,
          finishedAt: this.now().toISOString(),
        });
        continue;
      }
      try {
        const result = await this.runAction(workflow, action, event, currentFile, settings, manual);
        if (result.nextFile) currentFile = result.nextFile;
        steps.push({
          action: action.type,
          label: WORKFLOW_ACTION_LABELS[action.type],
          status: result.status,
          detail: result.detail,
          ...(result.output ? { output: result.output } : {}),
          startedAt: stepStarted,
          finishedAt: this.now().toISOString(),
        });
      } catch (error) {
        failed = true;
        lastError = messageOf(error);
        steps.push({
          action: action.type,
          label: WORKFLOW_ACTION_LABELS[action.type],
          status: 'error',
          detail: lastError.slice(0, 500),
          startedAt: stepStarted,
          finishedAt: this.now().toISOString(),
        });
      }
    }
    const run: WorkflowRun = {
      id: `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      workflowId: workflow.id,
      workflowName: workflow.name,
      trigger: workflow.trigger,
      triggerLabel: WORKFLOW_TRIGGER_LABELS[workflow.trigger],
      status: failed ? 'error' : 'success',
      ...(manual ? { manual: true } : {}),
      startedAt,
      finishedAt: this.now().toISOString(),
      ...(eventFileName(event) ? { fileName: eventFileName(event) } : {}),
      ...(event.task?.id ? { taskId: event.task.id } : {}),
      steps,
      ...(failed ? { error: lastError.slice(0, 500) } : {}),
    };
    try {
      this.deps.store.addRun(run);
    } catch {
      /* run history is best effort */
    }
    return run;
  }

  private requireFile(currentFile: string, action: WorkflowAction): string {
    if (!currentFile) throw new Error(`${WORKFLOW_ACTION_LABELS[action.type]} 需要文件路径，但当前事件没有文件`);
    return currentFile;
  }

  private async runAction(
    workflow: Workflow,
    action: WorkflowAction,
    event: WorkflowEvent,
    currentFile: string,
    settings: AppSettings,
    manual: boolean,
  ): Promise<{ status: 'ok' | 'skipped'; detail: string; output?: string; nextFile?: string }> {
    const ctx = buildWorkflowContext(workflow, { ...event, filePath: currentFile || event.filePath }, currentFile, this.now());
    switch (action.type) {
      case 'extract': {
        const file = this.requireFile(currentFile, action);
        if (manual && !fs.existsSync(file)) {
          return { status: 'skipped', detail: `试运行未找到示例文件：${file}` };
        }
        if (!isSupportedArchive(file)) return { status: 'skipped', detail: '不是受支持的 .zip 压缩包' };
        const destRootDir = action.destDir ? renderWorkflowTemplate(action.destDir, ctx) : undefined;
        const result = await extractZip(file, destRootDir ? { destRootDir } : {});
        return {
          status: 'ok',
          detail: `已解压 ${result.files} 个文件（${result.bytes} 字节）`,
          output: result.destDir,
        };
      }
      case 'transcode': {
        const file = this.requireFile(currentFile, action);
        if (manual && !fs.existsSync(file)) {
          return { status: 'skipped', detail: `试运行未找到示例文件：${file}` };
        }
        const target: TranscodeTarget = isTranscodeTarget(action.target) ? action.target : 'mp4';
        if (!canTranscode(file, target)) return { status: 'skipped', detail: `文件类型不适合转为 ${target}` };
        const result = await transcodeFile(file, target, {
          ffmpegPath: this.deps.ffmpegPath(),
          hardware: settings.postTranscodeHardware ?? 'auto',
        });
        return {
          status: 'ok',
          detail: `已转为 ${target}（${result.encoder}${result.hardware ? ' 硬件加速' : ''}）`,
          output: result.outputPath,
          nextFile: result.outputPath,
        };
      }
      case 'copy':
      case 'move': {
        const file = this.requireFile(currentFile, action);
        if (manual && !fs.existsSync(file)) {
          return { status: 'skipped', detail: `试运行未找到示例文件：${file}` };
        }
        const stat = await fsp.stat(file).catch(() => null);
        if (!stat || !stat.isFile()) throw new Error(`源文件不存在：${file}`);
        const destDir = renderWorkflowTemplate(action.destDir, ctx).trim();
        if (!destDir) throw new Error('目标目录为空');
        await fsp.mkdir(destDir, { recursive: true });
        const baseName = path.basename(file);
        let dest = path.join(destDir, baseName);
        if (path.resolve(dest) === path.resolve(file)) {
          return { status: 'skipped', detail: '源文件与目标位置相同' };
        }
        if (fs.existsSync(dest) && !action.overwrite) {
          dest = path.join(destDir, uniqueFilename(destDir, baseName, (candidate) => fs.existsSync(candidate)));
        }
        if (action.type === 'copy') {
          await fsp.cp(file, dest, { force: true });
          return { status: 'ok', detail: `已复制到 ${dest}`, output: dest };
        }
        try {
          await fsp.rename(file, dest);
        } catch {
          await fsp.cp(file, dest, { force: true });
          await fsp.rm(file, { force: true });
        }
        return { status: 'ok', detail: `已移动到 ${dest}`, output: dest, nextFile: dest };
      }
      case 'webhook': {
        const url = String(settings.webhookUrl || '').trim();
        if (!url) throw new Error('未配置 Webhook URL（设置 → 自动化）');
        if (!isValidWebhookUrl(url)) throw new Error('Webhook URL 必须是 http(s) 地址');
        const body = JSON.stringify({
          app: 'LocalDM',
          event: action.event || 'workflow',
          timestamp: this.now().toISOString(),
          workflow: { id: workflow.id, name: workflow.name, trigger: workflow.trigger },
          ...(event.task
            ? {
                task: {
                  id: event.task.id,
                  url: event.task.url,
                  filename: event.task.filename,
                  status: event.task.status,
                  category: event.task.category,
                  savePath: event.task.savePath,
                  totalBytes: event.task.totalBytes,
                  doneBytes: event.task.doneBytes,
                },
              }
            : {}),
          file: currentFile
            ? { path: currentFile, name: path.basename(currentFile), sizeBytes: ctx.sizeBytes }
            : undefined,
        });
        const timestamp = String(Date.now());
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          'User-Agent': 'LocalDM-Workflow/1.0',
          'X-LocalDM-Event': action.event || 'workflow',
          'X-LocalDM-Timestamp': timestamp,
        };
        if (settings.webhookSecret) headers['X-LocalDM-Signature'] = signWebhookBody(settings.webhookSecret, timestamp, body);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        timer.unref?.();
        try {
          const fetchImpl = this.deps.fetchImpl || fetch;
          const res = await fetchImpl(url, { method: 'POST', headers, body, signal: controller.signal });
          const text = await res.text().catch(() => '');
          if (!res.ok) throw new Error(`Webhook 返回 HTTP ${res.status} ${text.slice(0, 200)}`);
          return { status: 'ok', detail: `Webhook 已发送（HTTP ${res.status}）`, output: url };
        } finally {
          clearTimeout(timer);
        }
      }
      case 'plugin': {
        if (!settings.pluginsEnabled) throw new Error('插件功能已禁用');
        if (!this.deps.pluginManager) throw new Error('插件管理器不可用');
        const result = await this.deps.pluginManager.runWorkflowHook(action.pluginId, {
          workflowId: workflow.id,
          workflowName: workflow.name,
          trigger: workflow.trigger,
          manual,
          filePath: currentFile || undefined,
          fileName: currentFile ? path.basename(currentFile) : eventFileName(event),
          taskId: event.task?.id,
        });
        return {
          status: 'ok',
          detail:
            result.notices.length > 0
              ? result.notices.join(' / ').slice(0, 300)
              : result.logs.length > 0
                ? result.logs.slice(-3).join(' / ').slice(0, 300)
                : `插件 ${action.pluginId} 已执行`,
        };
      }
      case 'notify': {
        const message = renderWorkflowTemplate(action.message, ctx);
        (this.deps.notify || defaultNotify)(`LocalDM 工作流：${workflow.name}`, message);
        return { status: 'ok', detail: message.slice(0, 300) };
      }
      case 'run_command': {
        const command = renderWorkflowTemplate(action.command, ctx).trim();
        if (!command) throw new Error('命令为空');
        if (!isCommandWhitelisted(command, settings.workflowCommandWhitelist)) {
          throw new Error(`命令不在白名单中：${command}`);
        }
        const args = (action.args || []).map((arg) => renderWorkflowTemplate(arg, ctx));
        const result = await runCommand(command, args, action.timeoutMs || 30000);
        return {
          status: 'ok',
          detail: result.output ? `命令完成：${result.output.slice(0, 200)}` : '命令执行完成（退出码 0）',
          output: result.output,
        };
      }
      default:
        throw new Error(`未知动作：${(action as { type?: string }).type}`);
    }
  }

  private scheduleDue(workflow: Workflow, lastIso: string | undefined, now: Date): boolean {
    const schedule = workflow.schedule;
    if (!schedule) return false;
    const last = lastIso ? Date.parse(lastIso) : NaN;
    if (schedule.atTime) {
      const [hh, mm] = schedule.atTime.split(':').map(Number);
      const target = new Date(now);
      target.setHours(hh || 0, mm || 0, 0, 0);
      if (now.getTime() < target.getTime()) return false;
      return !Number.isFinite(last) || last < target.getTime();
    }
    const intervalMs = Math.max(1, schedule.intervalMinutes || 60) * 60_000;
    return !Number.isFinite(last) || now.getTime() - last >= intervalMs;
  }

  async runDueSchedules(nowDate?: Date): Promise<WorkflowRun[]> {
    if (!this.settings().workflowsEnabled) return [];
    const now = nowDate || this.now();
    const state = this.deps.store.loadState();
    let stateChanged = false;
    const runs: WorkflowRun[] = [];
    for (const workflow of this.deps.store.list()) {
      if (!workflow.enabled || workflow.trigger !== 'schedule') continue;
      if (!this.scheduleDue(workflow, state.lastSchedule[workflow.id], now)) continue;
      state.lastSchedule[workflow.id] = now.toISOString();
      stateChanged = true;
      const run = await this.executeWorkflow(workflow, { kind: 'schedule' }, false);
      runs.push(run);
    }
    if (stateChanged) this.deps.store.saveState(state);
    return runs;
  }

  async scanWatchFolders(nowDate?: Date): Promise<WorkflowRun[]> {
    if (!this.settings().workflowsEnabled) return [];
    const now = nowDate || this.now();
    const state = this.deps.store.loadState();
    let stateChanged = false;
    const runs: WorkflowRun[] = [];
    for (const workflow of this.deps.store.list()) {
      if (!workflow.enabled || workflow.trigger !== 'watch_folder' || !workflow.watch) continue;
      const watch = workflow.watch;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(watch.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      entries = entries.filter((entry) => entry.isFile() && !entry.name.startsWith('.')).slice(0, MAX_LISTED_FILES);
      let pattern: RegExp | null = null;
      if (watch.pattern) {
        try {
          pattern = new RegExp(watch.pattern);
        } catch {
          pattern = null;
        }
      }
      const isFirstBaseline = !state.watchSeen[workflow.id];
      const seen = state.watchSeen[workflow.id] || {};
      const nextSeen = isFirstBaseline ? {} : { ...seen };
      const settleMs = Math.max(0, watch.settleSeconds ?? 5) * 1000;
      const present = new Set<string>();
      for (const entry of entries) {
        if (pattern && !pattern.test(entry.name)) continue;
        const fullPath = path.join(watch.dir, entry.name);
        present.add(entry.name);
        const stat = await fsp.stat(fullPath).catch(() => null);
        if (!stat || !stat.isFile()) continue;
        if (isFirstBaseline) {
          // Record existing files as already handled so enabling a watcher does not re-process old files.
          nextSeen[entry.name] = { mtimeMs: stat.mtimeMs, size: stat.size, firstSeenAt: now.getTime(), processed: true };
          stateChanged = true;
          continue;
        }
        const prev = nextSeen[entry.name];
        let record: { mtimeMs: number; size: number; firstSeenAt: number; processed?: boolean };
        if (!prev) {
          record = { mtimeMs: stat.mtimeMs, size: stat.size, firstSeenAt: now.getTime(), processed: false };
          nextSeen[entry.name] = record;
          stateChanged = true;
          continue;
        }
        record = prev;
        if (prev.mtimeMs !== stat.mtimeMs || prev.size !== stat.size) {
          record = { mtimeMs: stat.mtimeMs, size: stat.size, firstSeenAt: now.getTime(), processed: false };
          nextSeen[entry.name] = record;
          stateChanged = true;
          continue;
        }
        if (prev.processed) continue;
        const stableFor = now.getTime() - Math.max(prev.firstSeenAt, stat.mtimeMs);
        if (stableFor < settleMs) continue;
        const event: WorkflowEvent = {
          kind: 'watch_folder',
          filePath: fullPath,
          fileName: entry.name,
          sizeBytes: stat.size,
          category: guessCategoryFromName(entry.name),
        };
        const run = await this.executeWorkflow(workflow, event, false);
        runs.push(run);
        nextSeen[entry.name] = { ...record, processed: true };
        stateChanged = true;
      }
      // Prune removed files.
      for (const key of Object.keys(nextSeen)) {
        if (!present.has(key)) {
          delete nextSeen[key];
          stateChanged = true;
        }
      }
      state.watchSeen[workflow.id] = nextSeen;
    }
    if (stateChanged) this.deps.store.saveState(state);
    return runs;
  }
}

export type { WorkflowRuntimeState };