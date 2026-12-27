/**
 * Environment diagnostics for the diagnostics center.
 * All checks are read-only / non-destructive and bounded by short timeouts.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AppSettings } from '../shared/types';
import type { ToolInfo } from '../shared/tools';
import {
  summarizeChecks,
  type DiagnosticsReport,
  type EnvCheck,
} from '../shared/diagnostics';

export interface DiagnosticsDeps {
  appRoot: string;
  version: string;
  settings: AppSettings;
  listTools: () => Promise<ToolInfo[]>;
  /** Current local API port (0 when the server is not running). */
  apiPort: number;
  apiRunning: boolean;
  /** Check the BT listen port (default 6881); tests can disable it. */
  checkBtPort?: boolean;
  fetchImpl?: typeof fetch;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function probeTcp(host: string, port: number, timeoutMs = 2000): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const socket = net.connect({ host, port });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok: false, error: `连接超时（${timeoutMs}ms）` });
    }, timeoutMs);
    timer.unref?.();
    socket.once('connect', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve({ ok: true });
    });
    socket.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, error: error.message });
    });
  });
}

export function probePortFree(port: number, host = '0.0.0.0'): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const server = net.createServer();
    let settled = false;
    const done = (value: { ok: boolean; error?: string }): void => {
      if (settled) return;
      settled = true;
      try {
        server.close();
      } catch {
        /* ignore */
      }
      resolve(value);
    };
    server.once('error', (error) => done({ ok: false, error: error.message }));
    server.listen(port, host, () => done({ ok: true }));
  });
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

async function checkDownloadDir(dir: string): Promise<EnvCheck> {
  const target = String(dir || '').trim();
  if (!target) {
    return {
      id: 'download_dir',
      label: '下载目录',
      status: 'error',
      detail: '未设置下载目录',
      hint: '请在设置中选择一个可写的下载目录。',
    };
  }
  const probe = path.join(target, `.localdm-write-test-${process.pid}-${Date.now()}`);
  try {
    await fsp.mkdir(target, { recursive: true });
    await fsp.writeFile(probe, 'ok', 'utf8');
    await fsp.rm(probe, { force: true });
  } catch (error) {
    return {
      id: 'download_dir',
      label: '下载目录',
      status: 'error',
      detail: `无法写入：${messageOf(error)}`,
      hint: '请检查目录权限或更换下载目录。',
    };
  }
  try {
    const stats = fs.statfsSync(target);
    const free = Number(stats.bavail) * Number(stats.bsize);
    if (Number.isFinite(free) && free < 200 * 1024 * 1024) {
      return {
        id: 'download_dir',
        label: '下载目录',
        status: 'warn',
        detail: `可写，但剩余空间仅 ${formatBytes(free)}`,
        hint: '建议清理磁盘或更换保存目录。',
      };
    }
    return {
      id: 'download_dir',
      label: '下载目录',
      status: 'ok',
      detail: `可写，剩余空间 ${formatBytes(free)}`,
    };
  } catch {
    return { id: 'download_dir', label: '下载目录', status: 'ok', detail: '目录可写（无法读取剩余空间）' };
  }
}

async function checkProxy(proxyUrl: string): Promise<EnvCheck> {
  const raw = String(proxyUrl || '').trim();
  if (!raw) {
    return { id: 'proxy', label: '网络代理', status: 'ok', detail: '未配置代理，将直连目标服务器' };
  }
  let parsed: URL;
  try {
    parsed = new URL(raw.includes('://') ? raw : `http://${raw}`);
  } catch {
    return {
      id: 'proxy',
      label: '网络代理',
      status: 'error',
      detail: '代理地址格式无效',
      hint: '代理地址应类似 http://127.0.0.1:7890',
    };
  }
  const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));
  const host = parsed.hostname;
  const result = await probeTcp(host, port, 2000);
  if (!result.ok) {
    return {
      id: 'proxy',
      label: '网络代理',
      status: 'error',
      detail: `${host}:${port} 无法连接（${result.error || '未知错误'}）`,
      hint: '请启动代理软件、检查端口，或在设置中清空代理改为直连。',
    };
  }
  return { id: 'proxy', label: '网络代理', status: 'ok', detail: `${host}:${port} TCP 连通` };
}

async function checkApi(apiPort: number, apiRunning: boolean, fetchImpl: typeof fetch): Promise<EnvCheck> {
  if (!apiRunning || !apiPort) {
    return {
      id: 'api',
      label: '本地 API 服务',
      status: 'warn',
      detail: '本地 API 未运行',
      hint: '浏览器扩展、CLI 与手机配对需要本地 API，请确认设置中的 API 端口未被占用。',
    };
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    const res = await fetchImpl(`http://127.0.0.1:${apiPort}/health`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) {
      return { id: 'api', label: '本地 API 服务', status: 'error', detail: `健康检查返回 HTTP ${res.status}` };
    }
    const body = (await res.json().catch(() => ({}))) as { app?: string; version?: string };
    return {
      id: 'api',
      label: '本地 API 服务',
      status: 'ok',
      detail: `127.0.0.1:${apiPort} 正常响应${body.version ? `（v${body.version}）` : ''}`,
    };
  } catch (error) {
    return {
      id: 'api',
      label: '本地 API 服务',
      status: 'error',
      detail: `端口已绑定但健康检查失败：${messageOf(error)}`,
    };
  }
}

export async function runEnvironmentDiagnostics(deps: DiagnosticsDeps): Promise<DiagnosticsReport> {
  const checks: EnvCheck[] = [];
  let tools: ToolInfo[] = [];
  try {
    tools = await deps.listTools();
  } catch (error) {
    checks.push({
      id: 'tools',
      label: '外部工具',
      status: 'error',
      detail: `检测失败：${messageOf(error)}`,
      hint: '请在设置 → 外部工具中重新检测并安装。',
    });
  }
  if (tools.length) {
    const missing = tools.filter((tool) => !tool.exists);
    const present = tools.filter((tool) => tool.exists);
    if (missing.length === 0) {
      checks.push({
        id: 'tools',
        label: '外部工具',
        status: 'ok',
        detail: present.map((tool) => `${tool.label}${tool.version ? ` ${tool.version}` : ''}`).join('、'),
      });
    } else if (missing.length === tools.length) {
      checks.push({
        id: 'tools',
        label: '外部工具',
        status: 'error',
        detail: `全部缺失：${missing.map((tool) => tool.label).join('、')}`,
        hint: '请在设置 → 外部工具中点击安装；缺少 aria2c 会退回直连引擎。',
      });
    } else {
      checks.push({
        id: 'tools',
        label: '外部工具',
        status: 'warn',
        detail: `缺少 ${missing.map((tool) => tool.label).join('、')}；可用：${present.map((tool) => tool.label).join('、')}`,
        hint: '按需在设置 → 外部工具中安装。',
      });
    }
  }

  checks.push(await checkDownloadDir(deps.settings.downloadDir));
  checks.push(await checkProxy(deps.settings.httpProxy));
  checks.push(await checkApi(deps.apiPort, deps.apiRunning, deps.fetchImpl ?? fetch));

  if (deps.checkBtPort !== false) {
    const bt = await probePortFree(6881);
    checks.push({
      id: 'bt_port',
      label: 'BT 监听端口',
      status: bt.ok ? 'ok' : 'warn',
      detail: bt.ok ? '6881 端口可用' : `6881 端口被占用（${bt.error || '未知'}），aria2 会自动尝试后续端口`,
      hint: bt.ok ? undefined : '如有其他 BT 客户端占用 6881，可关闭其中一个以避免速度下降。',
    });
  }

  const report: DiagnosticsReport = {
    generatedAt: new Date().toISOString(),
    appVersion: deps.version,
    platform: `${process.platform} ${process.arch} (${os.release()})`,
    checks,
    summary: summarizeChecks(checks),
  };
  return report;
}