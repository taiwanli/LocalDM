/**
 * Sandboxed post-download plugin host.
 *
 * Plugins live in <userData>/plugins/<id>/manifest.json + entry .js.
 * They run inside a fresh node:vm context with no require/process/fs/network globals
 * and a hard timeout. node:vm is a defense-in-depth boundary, not a strong security
 * sandbox for hostile code; only install plugins you trust.
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import type { DownloadTask } from '../shared/types';
import type { PluginInfo } from '../shared/ipc';

export const PLUGIN_HOOKS = ['onTaskAdded', 'onTaskCompleted', 'onTaskFailed'] as const;
export type PluginHook = (typeof PLUGIN_HOOKS)[number];

export interface PluginAction {
  notify?: string;
  copyTo?: string;
  moveTo?: string;
}

interface PluginManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: number;
  entry: string;
  hooks: PluginHook[];
  enabled: boolean;
}

interface LoadedPlugin {
  manifest: PluginManifest;
  dir: string;
  script: vm.Script | null;
  error?: string;
}

function isHook(value: unknown): value is PluginHook {
  return typeof value === 'string' && (PLUGIN_HOOKS as readonly string[]).includes(value);
}

function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export class PluginManager {
  private loaded: LoadedPlugin[] = [];

  constructor(private readonly pluginsDir: string) {}

  ensureDir(): void {
    fs.mkdirSync(this.pluginsDir, { recursive: true });
  }

  reload(): PluginInfo[] {
    this.ensureDir();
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
        const hooks = Array.isArray(raw.hooks) ? raw.hooks.filter(isHook) : [];
        if (!hooks.length) throw new Error('manifest.hooks 未声明有效钩子');
        if (raw.apiVersion !== undefined && Number(raw.apiVersion) !== 1) {
          throw new Error(`不支持的 apiVersion=${String(raw.apiVersion)}`);
        }
        const manifest: PluginManifest = {
          id,
          name: String(raw.name || id).slice(0, 80),
          version: String(raw.version || '0.0.0').slice(0, 40),
          apiVersion: 1,
          entry: entryFile,
          hooks,
          enabled: raw.enabled !== false,
        };
        const script = new vm.Script(code, { filename: `plugin:${id}/${entryFile}` });
        next.push({ manifest, dir, script });
      } catch (error) {
        next.push({
          manifest: {
            id,
            name: id,
            version: '0.0.0',
            apiVersion: 1,
            entry: 'index.js',
            hooks: [],
            enabled: false,
          },
          dir,
          script: null,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    this.loaded = next;
    return this.list();
  }

  list(): PluginInfo[] {
    return this.loaded.map((plugin) => ({
      id: plugin.manifest.id,
      name: plugin.manifest.name,
      version: plugin.manifest.version,
      hooks: plugin.manifest.hooks,
      enabled: plugin.manifest.enabled && !plugin.error,
      ...(plugin.error ? { error: plugin.error } : {}),
    }));
  }

  async runHook(hook: PluginHook, task: DownloadTask): Promise<PluginAction[]> {
    const actions: PluginAction[] = [];
    const contextJson = JSON.stringify({
      hook,
      task: {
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
      },
    });
    for (const plugin of this.loaded) {
      if (!plugin.manifest.enabled || !plugin.script || plugin.error) continue;
      if (!plugin.manifest.hooks.includes(hook)) continue;
      try {
        const sandbox: Record<string, unknown> = {
          console: {
            log: (...args: unknown[]) => console.log(`[plugin:${plugin.manifest.id}]`, ...args),
            warn: (...args: unknown[]) => console.warn(`[plugin:${plugin.manifest.id}]`, ...args),
            error: (...args: unknown[]) => console.error(`[plugin:${plugin.manifest.id}]`, ...args),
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
        plugin.script.runInContext(vmContext, { timeout: 800 });
        // Invoke registered handlers inside the VM so the timeout still applies.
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
      } catch (error) {
        console.error(
          `[plugins] ${plugin.manifest.id} ${hook} failed:`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    return actions;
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