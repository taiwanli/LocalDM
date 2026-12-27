/**
 * Sandboxed post-download plugin host.
 *
 * Plugins live in <userData>/plugins/<id>/manifest.json + entry .js.
 * - apiVersion 1 (legacy): runs inside a node:vm context in the main process with a 800/1200ms timeout.
 * - apiVersion 2: runs in an isolated worker_thread (32MB heap, hard timeout, terminated on timeout)
 *   with an explicit permission list (task:read, notify, copyTo, moveTo) and controlled host APIs.
 * node:vm is a defense-in-depth boundary, not a strong security sandbox; only install trusted plugins.
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { Worker } from 'node:worker_threads';
import { verifyPluginSignature, type PluginSignatureStatus } from './pluginSignature';
import type { DownloadTask } from '../shared/types';
import type { PluginAuditEntry, PluginInfo } from '../shared/ipc';

export const PLUGIN_HOOKS = ['onTaskAdded', 'onTaskCompleted', 'onTaskFailed', 'onWorkflow'] as const;
export type PluginHook = (typeof PLUGIN_HOOKS)[number];

export const PLUGIN_PERMISSIONS = ['task:read', 'notify', 'copyTo', 'moveTo', 'workflow:read'] as const;
export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

export interface PluginAction {
  notify?: string;
  copyTo?: string;
  moveTo?: string;
}

interface PluginManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: 1 | 2;
  entry: string;
  hooks: PluginHook[];
  permissions: PluginPermission[];
  enabled: boolean;
  signatureStatus?: PluginSignatureStatus;
  signerFingerprint?: string;
}

interface PluginRuntime {
  runCount: number;
  failureCount: number;
  lastRunAt?: string;
  lastError?: string;
  logs: string[];
}

interface LoadedPlugin {
  manifest: PluginManifest;
  dir: string;
  script: vm.Script | null;
  code?: string;
  error?: string;
}

function isHook(value: unknown): value is PluginHook {
  return typeof value === 'string' && (PLUGIN_HOOKS as readonly string[]).includes(value);
}

function isPermission(value: unknown): value is PluginPermission {
  return typeof value === 'string' && (PLUGIN_PERMISSIONS as readonly string[]).includes(value);
}

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Self-contained worker entry (serialized with Function#toString and run via `new Worker(code, {eval:true})`).
 * No closures over module scope may be referenced here.
 */
function pluginWorkerMain(): void {
  const { parentPort, workerData } = require('node:worker_threads');
  const vm = require('node:vm');
  const data = workerData as {
    code: string;
    hook: string;
    ctx: unknown;
    permissions: string[];
  };
  const permissions: string[] = Array.isArray(data.permissions) ? data.permissions : [];
  const actions: Array<Record<string, string>> = [];
  const logs: string[] = [];
  const requirePermission = (permission: string): void => {
    if (!permissions.includes(permission)) {
      throw new Error(`permission denied: ${permission}`);
    }
  };
  const pushAction = (raw: unknown): void => {
    if (!raw || typeof raw !== 'object') return;
    const item = raw as Record<string, unknown>;
    if (typeof item.notify === 'string' && item.notify.trim()) {
      requirePermission('notify');
      actions.push({ notify: item.notify.trim().slice(0, 200) });
    }
    if (typeof item.copyTo === 'string' && item.copyTo.trim()) {
      requirePermission('copyTo');
      actions.push({ copyTo: item.copyTo.trim() });
    }
    if (typeof item.moveTo === 'string' && item.moveTo.trim()) {
      requirePermission('moveTo');
      actions.push({ moveTo: item.moveTo.trim() });
    }
  };
  const host = {
    notify(message: unknown): void {
      requirePermission('notify');
      actions.push({ notify: String(message ?? '').trim().slice(0, 200) });
    },
    copyTo(dir: unknown): void {
      requirePermission('copyTo');
      actions.push({ copyTo: String(dir ?? '').trim() });
    },
    moveTo(dir: unknown): void {
      requirePermission('moveTo');
      actions.push({ moveTo: String(dir ?? '').trim() });
    },
    log(message: unknown): void {
      if (logs.length < 30) logs.push(String(message ?? '').slice(0, 300));
    },
  };
  const consoleProxy = {
    log: (...args: unknown[]) => {
      if (logs.length < 30) logs.push(args.map((arg) => String(arg)).join(' ').slice(0, 300));
    },
    warn: (...args: unknown[]) => {
      if (logs.length < 30) logs.push(args.map((arg) => String(arg)).join(' ').slice(0, 300));
    },
    error: (...args: unknown[]) => {
      if (logs.length < 30) logs.push(args.map((arg) => String(arg)).join(' ').slice(0, 300));
    },
  };
  (async () => {
    const moduleRef: { exports: unknown } = { exports: {} };
    const exportsRef = moduleRef.exports as Record<string, unknown>;
    const sandbox: Record<string, unknown> = {
      module: moduleRef,
      exports: exportsRef,
      console: consoleProxy,
      host,
      __hook: data.hook,
      __ctx: data.ctx,
    };
    const context = vm.createContext(sandbox, {
      name: 'localdm-plugin-v2',
      codeGeneration: { strings: false, wasm: false },
    });
    vm.runInContext(data.code, context, { timeout: 1500 });
    const exported = moduleRef.exports as Record<string, unknown> | ((...args: unknown[]) => unknown);
    let fn: ((ctx: unknown, hostApi: unknown) => unknown) | null = null;
    if (typeof exported === 'function') {
      fn = exported as (ctx: unknown, hostApi: unknown) => unknown;
    } else if (exported && typeof exported[data.hook] === 'function') {
      fn = exported[data.hook] as (ctx: unknown, hostApi: unknown) => unknown;
    } else if (
      exported &&
      exported.hooks &&
      typeof (exported.hooks as Record<string, unknown>)[data.hook] === 'function'
    ) {
      fn = (exported.hooks as Record<string, (ctx: unknown, hostApi: unknown) => unknown>)[data.hook];
    }
    if (!fn) {
      parentPort.postMessage({ ok: true, actions: [], logs: [`hook not implemented: ${data.hook}`] });
      return;
    }
    let result = fn(JSON.parse(JSON.stringify(data.ctx)), host);
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      result = await result;
    }
    if (Array.isArray(result)) {
      for (const item of result) pushAction(item);
    } else if (result && typeof result === 'object') {
      pushAction(result);
    }
    parentPort.postMessage({ ok: true, actions, logs });
  })().catch((error: unknown) => {
    parentPort.postMessage({
      ok: false,
      error: error && (error as Error).message ? String((error as Error).message) : String(error),
      logs,
    });
  });
}

const WORKER_SOURCE = `(${pluginWorkerMain.toString()})();`;

export interface PluginSecurityOptions {
  requireSignature?: boolean;
  trustedKeys?: string;
}

export class PluginManager {
  private loaded: LoadedPlugin[] = [];
  private readonly runtime = new Map<string, PluginRuntime>();
  private audit: PluginAuditEntry[] = [];
  private auditLoaded = false;
  private security: PluginSecurityOptions = {};

  constructor(private readonly pluginsDir: string, options: PluginSecurityOptions = {}) {
    this.security = { ...options };
  }

  configureSecurity(options: PluginSecurityOptions): void {
    this.security = { ...this.security, ...options };
  }

  private auditPath(): string {
    return path.join(this.pluginsDir, 'audit.log');
  }

  private loadAudit(): void {
    if (this.auditLoaded) return;
    this.auditLoaded = true;
    try {
      const raw = fs.readFileSync(this.auditPath(), 'utf8');
      const entries: PluginAuditEntry[] = [];
      for (const line of raw.split(/\r?\n/).slice(-300)) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as PluginAuditEntry;
          if (parsed && typeof parsed.ts === 'string' && typeof parsed.action === 'string') entries.push(parsed);
        } catch {
          /* skip malformed audit line */
        }
      }
      this.audit = entries.slice(-300);
    } catch {
      this.audit = [];
    }
  }

  private recordAudit(entry: Omit<PluginAuditEntry, 'ts'>): void {
    this.loadAudit();
    const full: PluginAuditEntry = { ts: new Date().toISOString(), ...entry };
    this.audit = [...this.audit, full].slice(-300);
    try {
      this.ensureDir();
      fs.appendFileSync(this.auditPath(), `${JSON.stringify(full)}\n`, 'utf8');
    } catch {
      /* audit log persistence is best effort */
    }
  }

  getAuditLog(limit = 100): PluginAuditEntry[] {
    this.loadAudit();
    return this.audit.slice(-Math.max(1, Math.min(300, limit))).reverse();
  }

  clearAuditLog(): void {
    this.audit = [];
    try {
      fs.rmSync(this.auditPath(), { force: true });
    } catch {
      /* ignore */
    }
  }

  ensureDir(): void {
    fs.mkdirSync(this.pluginsDir, { recursive: true });
  }

  private statePath(): string {
    return path.join(this.pluginsDir, '.state.json');
  }

  private readState(): Record<string, boolean> {
    try {
      const raw = JSON.parse(fs.readFileSync(this.statePath(), 'utf8')) as Record<string, unknown>;
      const out: Record<string, boolean> = {};
      for (const [id, value] of Object.entries(raw)) {
        if (typeof value === 'boolean') out[id] = value;
      }
      return out;
    } catch {
      return {};
    }
  }

  private writeState(): void {
    try {
      this.ensureDir();
      const state: Record<string, boolean> = {};
      for (const plugin of this.loaded) state[plugin.manifest.id] = plugin.manifest.enabled;
      const tmp = `${this.statePath()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, this.statePath());
    } catch {
      /* state persistence is best effort */
    }
  }

  private runtimeFor(id: string): PluginRuntime {
    let entry = this.runtime.get(id);
    if (!entry) {
      entry = { runCount: 0, failureCount: 0, logs: [] };
      this.runtime.set(id, entry);
    }
    return entry;
  }

  private recordRun(id: string, ok: boolean, error?: string, logs?: string[]): void {
    const runtime = this.runtimeFor(id);
    runtime.runCount += 1;
    runtime.lastRunAt = new Date().toISOString();
    if (logs?.length) runtime.logs = [...runtime.logs, ...logs].slice(-30);
    if (ok) {
      runtime.lastError = undefined;
    } else {
      runtime.failureCount += 1;
      runtime.lastError = error || 'plugin error';
    }
  }

  reload(): PluginInfo[] {
    this.ensureDir();
    this.loadAudit();
    const state = this.readState();
    const previousRuntime = new Map(this.runtime);
    this.runtime.clear();
    for (const [id, value] of previousRuntime) this.runtime.set(id, value);

    const next: LoadedPlugin[] = [];
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(this.pluginsDir, { withFileTypes: true });
    } catch {
      entries = [];
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(this.pluginsDir, entry.name);
      const manifestPath = path.join(dir, 'manifest.json');
      if (!fs.existsSync(manifestPath)) continue;
      const id = entry.name.replace(/[^A-Za-z0-9._-]/g, '');
      let sigStatus: PluginSignatureStatus | undefined;
      let sigFingerprint: string | undefined;
      let signatureBlocked = '';
      try {
        const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
        const entryFile = String(raw.entry || 'index.js').trim();
        if (!/^[A-Za-z0-9._/-]+\.js$/.test(entryFile) || entryFile.includes('..')) {
          throw new Error('entry 必须是插件目录内的 .js 文件');
        }
        const scriptPath = path.resolve(dir, entryFile);
        if (!isInside(dir, scriptPath)) throw new Error('entry 越出插件目录');
        if (!fs.existsSync(scriptPath)) throw new Error(`找不到入口文件 ${entryFile}`);
        const code = fs.readFileSync(scriptPath, 'utf8');
        if (code.length > 256 * 1024) throw new Error('插件脚本超过 256 KB 上限');
        const signature = verifyPluginSignature(
          code,
          { signature: raw.signature, publicKey: raw.publicKey },
          this.security.trustedKeys,
        );
        sigStatus = signature.status;
        sigFingerprint = signature.signerFingerprint;
        if (signature.status === 'invalid') {
          signatureBlocked = `插件签名无效：${signature.detail || '签名校验失败'}`;
        } else if (this.security.requireSignature && signature.status !== 'valid') {
          signatureBlocked =
            signature.status === 'unsigned'
              ? '插件未签名，已按安全策略（要求签名）拒绝加载'
              : `插件签名未通过信任校验：${signature.detail || ''}`;
        }
        if (signatureBlocked) {
          this.recordAudit({
            action: 'signature_blocked',
            pluginId: id,
            ok: false,
            detail: signatureBlocked,
          });
          throw new Error(signatureBlocked);
        }
        const hooks = Array.isArray(raw.hooks) ? raw.hooks.filter(isHook) : [];
        if (!hooks.length) throw new Error('manifest.hooks 未声明有效钩子');
        const rawApi = raw.apiVersion === undefined ? 1 : Number(raw.apiVersion);
        if (rawApi !== 1 && rawApi !== 2) {
          throw new Error(`不支持的 apiVersion=${String(raw.apiVersion)}`);
        }
        const apiVersion = rawApi as 1 | 2;
        let permissions: PluginPermission[] = [];
        if (apiVersion === 2) {
          const rawPermissions = Array.isArray(raw.permissions) ? raw.permissions : [];
          const invalid = rawPermissions.filter((item) => !isPermission(item));
          if (invalid.length) {
            throw new Error(`未知权限：${invalid.map((item) => String(item)).join(', ')}`);
          }
          permissions = [...new Set(rawPermissions as PluginPermission[])];
        }
        // Persisted user state overrides manifest.enabled (defaulting to manifest value).
        const enabled = typeof state[id] === 'boolean' ? state[id] : raw.enabled !== false;
        const manifest: PluginManifest = {
          id,
          name: String(raw.name || id).slice(0, 80),
          version: String(raw.version || '0.0.0').slice(0, 40),
          apiVersion,
          entry: entryFile,
          hooks,
          permissions,
          enabled,
          ...(sigStatus ? { signatureStatus: sigStatus } : {}),
          ...(sigFingerprint ? { signerFingerprint: sigFingerprint } : {}),
        };
        if (apiVersion === 1) {
          const script = new vm.Script(code, { filename: `plugin:${id}/${entryFile}` });
          next.push({ manifest, dir, script, code });
        } else {
          // Compile-check only; the worker evaluates the module wrapper in its own vm context.
          new vm.Script(`(function (module, exports) {\n${code}\n})`, {
            filename: `plugin-v2:${id}/${entryFile}`,
          });
          next.push({ manifest, dir, script: null, code });
        }
      } catch (error) {
        next.push({
          manifest: {
            id,
            name: id,
            version: '0.0.0',
            apiVersion: 1,
            entry: 'index.js',
            hooks: [],
            permissions: [],
            enabled: false,
            ...(sigStatus ? { signatureStatus: sigStatus } : {}),
            ...(sigFingerprint ? { signerFingerprint: sigFingerprint } : {}),
          },
          dir,
          script: null,
          error: messageOf(error),
        });
      }
    }
    this.loaded = next;
    this.recordAudit({
      action: 'reload',
      pluginId: '*',
      ok: true,
      detail: `loaded=${next.length} blocked=${next.filter((item) => Boolean(item.error)).length}`,
    });
    return this.list();
  }

  list(): PluginInfo[] {
    return this.loaded.map((plugin) => {
      const runtime = this.runtime.get(plugin.manifest.id);
      return {
        id: plugin.manifest.id,
        name: plugin.manifest.name,
        version: plugin.manifest.version,
        apiVersion: plugin.manifest.apiVersion,
        permissions: plugin.manifest.permissions,
        hooks: plugin.manifest.hooks,
        enabled: plugin.manifest.enabled && !plugin.error,
        ...(plugin.manifest.signatureStatus ? { signatureStatus: plugin.manifest.signatureStatus } : {}),
        ...(plugin.manifest.signerFingerprint ? { signerFingerprint: plugin.manifest.signerFingerprint } : {}),
        ...(plugin.error ? { error: plugin.error } : {}),
        ...(runtime
          ? {
              runCount: runtime.runCount,
              failureCount: runtime.failureCount,
              ...(runtime.lastRunAt ? { lastRunAt: runtime.lastRunAt } : {}),
              ...(runtime.lastError ? { lastError: runtime.lastError } : {}),
              ...(runtime.logs.length ? { logs: runtime.logs.slice(-10) } : {}),
            }
          : { runCount: 0, failureCount: 0 }),
      };
    });
  }

  /** Enable/disable a plugin without editing its manifest; persisted to plugins/.state.json. */
  setEnabled(id: string, enabled: boolean): PluginInfo[] {
    const plugin = this.loaded.find((item) => item.manifest.id === id);
    if (!plugin) throw new Error(`插件不存在：${id}`);
    if (plugin.error && enabled) throw new Error(`插件加载失败，无法启用：${plugin.error}`);
    plugin.manifest.enabled = Boolean(enabled);
    this.writeState();
    this.recordAudit({
      action: enabled ? 'enable' : 'disable',
      pluginId: id,
      ok: true,
    });
    return this.list();
  }

  getLogs(id: string): string[] {
    return [...(this.runtime.get(id)?.logs || [])];
  }

  private taskSummary(task: DownloadTask, withDetails: boolean): Record<string, unknown> {
    if (!withDetails) {
      return {
        id: task.id,
        filename: task.filename,
        status: task.status,
      };
    }
    return {
      id: task.id,
      url: task.url,
      filename: task.filename,
      savePath: task.savePath,
      category: task.category,
      status: task.status,
      totalBytes: task.totalBytes,
      doneBytes: task.doneBytes,
      sha256: task.sha256,
      error: task.error,
      ruleId: task.ruleId,
    };
  }

  private async runV1(
    plugin: LoadedPlugin,
    hook: PluginHook,
    context: Record<string, unknown>,
  ): Promise<PluginAction[]> {
    const actions: PluginAction[] = [];
    const contextJson = JSON.stringify({ hook, ...context });
    const logs: string[] = [];
    const sandbox: Record<string, unknown> = {
      console: {
        log: (...args: unknown[]) => {
          logs.push(args.map(String).join(' ').slice(0, 300));
          console.log(`[plugin:${plugin.manifest.id}]`, ...args);
        },
        warn: (...args: unknown[]) => {
          logs.push(args.map(String).join(' ').slice(0, 300));
          console.warn(`[plugin:${plugin.manifest.id}]`, ...args);
        },
        error: (...args: unknown[]) => {
          logs.push(args.map(String).join(' ').slice(0, 300));
          console.error(`[plugin:${plugin.manifest.id}]`, ...args);
        },
      },
      __hook: hook,
      __ctx: contextJson,
      __handlers: [] as unknown[],
      registerHook: (name: string, fn: unknown) => {
        if (name === hook && typeof fn === 'function') {
          (sandbox.__handlers as unknown[]).push(fn);
        }
      },
    };
    const vmContext = vm.createContext(sandbox, {
      name: `localdm-plugin-${plugin.manifest.id}`,
      codeGeneration: { strings: false, wasm: false },
    });
    plugin.script!.runInContext(vmContext, { timeout: 800 });
    const json = vm.runInContext(
      `JSON.stringify(__handlers.map(function (fn) { return fn(JSON.parse(__ctx)); }).filter(function (v) { return v && typeof v === 'object'; }))`,
      vmContext,
      { timeout: 1200 },
    );
    const results = JSON.parse(String(json || '[]')) as Array<Record<string, unknown>>;
    for (const result of results) {
      const action: PluginAction = {};
      if (typeof result.notify === 'string' && result.notify.trim()) {
        action.notify = result.notify.trim().slice(0, 200);
      }
      if (typeof result.copyTo === 'string' && result.copyTo.trim()) {
        action.copyTo = path.resolve(result.copyTo.trim());
      }
      if (typeof result.moveTo === 'string' && result.moveTo.trim()) {
        action.moveTo = path.resolve(result.moveTo.trim());
      }
      if (Object.keys(action).length) actions.push(action);
    }
    this.recordRun(plugin.manifest.id, true, undefined, logs);
    return actions;
  }

  private async runV2(
    plugin: LoadedPlugin,
    hook: PluginHook,
    context: Record<string, unknown>,
  ): Promise<PluginAction[]> {
    const id = plugin.manifest.id;
    const permissions = plugin.manifest.permissions;
    const ctx = { hook, ...context };
    const timeoutMs = 3000;
    const result = await new Promise<{
      ok: boolean;
      actions?: Array<Record<string, unknown>>;
      logs?: string[];
      error?: string;
    }>((resolve, reject) => {
      let settled = false;
      const worker = new Worker(WORKER_SOURCE, {
        eval: true,
        workerData: {
          code: plugin.code || '',
          hook,
          ctx,
          permissions,
        },
        resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8, stackSizeMb: 4 },
        env: {},
        stdout: true,
        stderr: true,
      });
      worker.stdout?.resume();
      worker.stderr?.resume();
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        void worker.terminate().catch(() => undefined);
        reject(new Error(`v2 插件执行超时（${timeoutMs}ms）`));
      }, timeoutMs);
      timer.unref?.();
      worker.on('message', (message) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        void worker.terminate().catch(() => undefined);
        resolve(message);
      });
      worker.on('error', (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      });
      worker.on('exit', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error(`v2 插件工作线程提前退出（code=${code}）`));
      });
    });
    if (!result.ok) throw new Error(result.error || 'v2 插件执行失败');
    const actions: PluginAction[] = [];
    for (const raw of result.actions || []) {
      const action: PluginAction = {};
      if (typeof raw.notify === 'string' && raw.notify.trim() && permissions.includes('notify')) {
        action.notify = raw.notify.trim().slice(0, 200);
      }
      if (typeof raw.copyTo === 'string' && raw.copyTo.trim() && permissions.includes('copyTo')) {
        action.copyTo = path.resolve(raw.copyTo.trim());
      }
      if (typeof raw.moveTo === 'string' && raw.moveTo.trim() && permissions.includes('moveTo')) {
        action.moveTo = path.resolve(raw.moveTo.trim());
      }
      if (Object.keys(action).length) actions.push(action);
    }
    this.recordRun(id, true, undefined, result.logs || []);
    return actions;
  }

  async runHook(hook: PluginHook, task: DownloadTask): Promise<PluginAction[]> {
    const actions: PluginAction[] = [];
    for (const plugin of this.loaded) {
      if (!plugin.manifest.enabled || plugin.error) continue;
      if (!plugin.manifest.hooks.includes(hook)) continue;
      try {
        const produced =
          plugin.manifest.apiVersion === 2
            ? await this.runV2(plugin, hook, {
                task: this.taskSummary(task, plugin.manifest.permissions.includes('task:read')),
              })
            : await this.runV1(plugin, hook, { task: this.taskSummary(task, true) });
        actions.push(...produced);
        this.recordAudit({
          action: 'run',
          pluginId: plugin.manifest.id,
          hook,
          ok: true,
          detail: produced.length ? `actions=${produced.length}` : undefined,
        });
      } catch (error) {
        const message = messageOf(error);
        this.recordRun(plugin.manifest.id, false, message);
        this.recordAudit({
          action: 'run',
          pluginId: plugin.manifest.id,
          hook,
          ok: false,
          detail: message.slice(0, 200),
        });
        console.error(`[plugins] ${plugin.manifest.id} ${hook} failed:`, message);
      }
    }
    return actions;
  }

  /** Execute one plugin's onWorkflow hook for a workflow action; only notify actions are returned. */
  async runWorkflowHook(
    pluginId: string,
    data: Record<string, unknown>,
  ): Promise<{ pluginId: string; notices: string[]; logs: string[] }> {
    const plugin = this.loaded.find((item) => item.manifest.id === pluginId);
    if (!plugin) throw new Error(`插件不存在：${pluginId}`);
    if (plugin.error) throw new Error(`插件加载失败：${plugin.error}`);
    if (!plugin.manifest.enabled) throw new Error(`插件未启用：${pluginId}`);
    if (!plugin.manifest.hooks.includes('onWorkflow')) {
      throw new Error(`插件 ${pluginId} 未在 manifest.hooks 中声明 onWorkflow 钩子`);
    }
    try {
      const context =
        plugin.manifest.apiVersion === 2
          ? {
              workflow: plugin.manifest.permissions.includes('workflow:read') ? data : undefined,
              permissions: plugin.manifest.permissions,
            }
          : { workflow: data };
      const produced =
        plugin.manifest.apiVersion === 2
          ? await this.runV2(plugin, 'onWorkflow', context)
          : await this.runV1(plugin, 'onWorkflow', context);
      const notices = produced.map((action) => action.notify).filter((value): value is string => Boolean(value));
      const logs = this.getLogs(pluginId).slice(-5);
      this.recordAudit({
        action: 'run',
        pluginId,
        hook: 'onWorkflow',
        ok: true,
        detail: notices.join(' / ').slice(0, 200) || undefined,
      });
      return { pluginId, notices, logs };
    } catch (error) {
      const message = messageOf(error);
      this.recordRun(pluginId, false, message);
      this.recordAudit({
        action: 'run',
        pluginId,
        hook: 'onWorkflow',
        ok: false,
        detail: message.slice(0, 200),
      });
      throw error;
    }
  }
}

/** Apply copy/move actions; returns the new savePath when a file was moved. */
export async function applyPluginFileActions(
  task: DownloadTask,
  actions: PluginAction[],
): Promise<{ movedTo?: string; notices: string[] }> {
  const fsp = await import('node:fs/promises');
  const notices: string[] = [];
  let movedTo: string | undefined;
  for (const action of actions) {
    if (action.notify) notices.push(action.notify);
    const source = movedTo || task.savePath;
    const exists = fs.existsSync(source);
    if (action.copyTo && exists) {
      await fsp.mkdir(action.copyTo, { recursive: true });
      const dest = path.join(action.copyTo, path.basename(source));
      if (path.resolve(dest) !== path.resolve(source)) {
        await fsp.cp(source, dest, { recursive: true, force: true });
      }
    }
    if (action.moveTo && exists) {
      await fsp.mkdir(action.moveTo, { recursive: true });
      const dest = path.join(action.moveTo, path.basename(source));
      if (path.resolve(dest) !== path.resolve(source)) {
        try {
          await fsp.rename(source, dest);
        } catch {
          await fsp.cp(source, dest, { recursive: true, force: true });
          await fsp.rm(source, { recursive: true, force: true });
        }
        movedTo = dest;
      }
    }
  }
  return { movedTo, notices };
}