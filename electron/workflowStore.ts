/**
 * JSON persistence for workflows, run history and schedule/watch runtime state.
 * Uses tmp+rename (with Windows direct-write fallback) like the other stores.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  exportedWorkflowJson,
  normalizeWorkflow,
  normalizeWorkflowList,
  parseWorkflowImport,
  type Workflow,
  type WorkflowRun,
} from '../shared/workflows';

export interface WorkflowRuntimeState {
  /** workflowId -> ISO time of the last scheduled/manual run. */
  lastSchedule: Record<string, string>;
  /** workflowId -> file key -> { mtimeMs, size, firstSeenAt } for folder watching. */
  watchSeen: Record<string, Record<string, { mtimeMs: number; size: number; firstSeenAt: number; processed?: boolean }>>;
}

const EMPTY_STATE: WorkflowRuntimeState = { lastSchedule: {}, watchSeen: {} };
const MAX_RUNS = 200;
const MAX_WORKFLOWS = 100;

function writeJsonAtomic(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payload = JSON.stringify(value, null, 2);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, payload, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    fs.writeFileSync(file, payload, 'utf8');
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
  } catch {
    return null;
  }
}

export class WorkflowStore {
  private cache: Workflow[] | null = null;

  constructor(private readonly userDataDir: string) {}

  private workflowsPath(): string {
    return path.join(this.userDataDir, 'workflows.json');
  }

  private runsPath(): string {
    return path.join(this.userDataDir, 'workflow-runs.json');
  }

  private statePath(): string {
    return path.join(this.userDataDir, 'workflow-state.json');
  }

  list(): Workflow[] {
    if (!this.cache) {
      this.cache = normalizeWorkflowList(readJson(this.workflowsPath()));
    }
    return this.cache.map((workflow) => ({ ...workflow, actions: workflow.actions.map((action) => ({ ...action })) }));
  }

  private persist(): void {
    writeJsonAtomic(this.workflowsPath(), { version: 1, workflows: this.cache || [] });
  }

  upsert(raw: unknown): Workflow {
    const workflows = this.list();
    const now = new Date().toISOString();
    const rawId = raw && typeof raw === 'object' ? String((raw as { id?: unknown }).id || '') : '';
    const existingIndex = rawId ? workflows.findIndex((item) => item.id === rawId) : -1;
    const existing = existingIndex >= 0 ? workflows[existingIndex] : null;
    const normalized = normalizeWorkflow(
      {
        ...(raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}),
        ...(existing ? { id: existing.id, createdAt: existing.createdAt } : {}),
      },
      now,
    );
    const next: Workflow = { ...normalized, updatedAt: now };
    if (existingIndex >= 0) workflows[existingIndex] = next;
    else {
      if (workflows.length >= MAX_WORKFLOWS) throw new Error(`工作流数量已达上限（${MAX_WORKFLOWS}）`);
      workflows.push(next);
    }
    this.cache = workflows;
    this.persist();
    return next;
  }

  remove(id: string): boolean {
    const workflows = this.list();
    const next = workflows.filter((item) => item.id !== id);
    if (next.length === workflows.length) return false;
    this.cache = next;
    this.persist();
    return true;
  }

  setEnabled(id: string, enabled: boolean): Workflow {
    const workflows = this.list();
    const target = workflows.find((item) => item.id === id);
    if (!target) throw new Error(`工作流不存在：${id}`);
    target.enabled = Boolean(enabled);
    target.updatedAt = new Date().toISOString();
    this.cache = workflows;
    this.persist();
    return target;
  }

  exportJson(ids?: string[]): string {
    const all = this.list();
    const selected = ids && ids.length ? all.filter((item) => ids.includes(item.id)) : all;
    return exportedWorkflowJson(selected);
  }

  importJson(text: string, options: { replace?: boolean } = {}): Workflow[] {
    const incoming = parseWorkflowImport(text);
    const workflows = options.replace ? [] : this.list();
    const now = new Date().toISOString();
    const imported: Workflow[] = [];
    for (const item of incoming) {
      let id = item.id;
      let suffix = 2;
      while (workflows.some((existing) => existing.id === id)) {
        id = `${item.id}-${suffix}`;
        suffix += 1;
      }
      const workflow: Workflow = {
        ...item,
        id,
        createdAt: now,
        updatedAt: now,
      };
      workflows.push(workflow);
      imported.push(workflow);
    }
    if (workflows.length > MAX_WORKFLOWS) {
      throw new Error(`导入后工作流数量将超过上限（${MAX_WORKFLOWS}）`);
    }
    this.cache = workflows;
    this.persist();
    return imported;
  }

  listRuns(workflowId?: string, limit = 100): WorkflowRun[] {
    const raw = readJson(this.runsPath());
    const runs = Array.isArray(raw) ? raw.filter((item): item is WorkflowRun => Boolean(item && typeof item === 'object' && typeof (item as WorkflowRun).id === 'string')) : [];
    const filtered = workflowId ? runs.filter((run) => run.workflowId === workflowId) : runs;
    return filtered.slice(-Math.max(1, Math.min(MAX_RUNS, limit))).reverse();
  }

  addRun(run: WorkflowRun): void {
    const raw = readJson(this.runsPath());
    const runs = Array.isArray(raw) ? (raw as WorkflowRun[]) : [];
    runs.push(run);
    writeJsonAtomic(this.runsPath(), runs.slice(-MAX_RUNS));
  }

  clearRuns(): void {
    writeJsonAtomic(this.runsPath(), []);
  }

  loadState(): WorkflowRuntimeState {
    const raw = readJson(this.statePath());
    if (!raw || typeof raw !== 'object') return { lastSchedule: {}, watchSeen: {} };
    const input = raw as Partial<WorkflowRuntimeState>;
    return {
      lastSchedule: input.lastSchedule && typeof input.lastSchedule === 'object' ? { ...input.lastSchedule } : {},
      watchSeen: input.watchSeen && typeof input.watchSeen === 'object' ? { ...input.watchSeen } : {},
    };
  }

  saveState(state: WorkflowRuntimeState): void {
    writeJsonAtomic(this.statePath(), {
      lastSchedule: state.lastSchedule || {},
      watchSeen: state.watchSeen || {},
    });
  }
}