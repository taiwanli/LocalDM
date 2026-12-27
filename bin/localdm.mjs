#!/usr/bin/env node
/** LocalDM command line client (talks to the local HTTP API). */

import fs from 'node:fs';
import { createClient, LocalDmApiError } from './localdm-client.mjs';

const HELP = `LocalDM CLI

用法：
  localdm status                       查看运行状态与统计
  localdm list [--json]                列出任务
  localdm add <url> [选项]             新建下载任务
      --save-dir <dir>  --paused  --priority <0高|1普通|2低>  --title <name>
      --mirror <url>（可重复）  --header "Key: Value"（可重复）
      --bt-select-files <1,3-5>  --seed-ratio <n>  --seed-time <min>  --upload-limit <bytes/s>
  localdm pause|resume|retry|remove <id> [--delete-files]
  localdm rules [list|preview <url>|add <json>|remove <id>|export <file>|import <file>]
  localdm plugins [list|reload]
  localdm settings
  localdm webhook-test

全局选项：
  --port <port>   --token <token>   --json
环境变量：LOCALDM_PORT、LOCALDM_TOKEN、LOCALDM_HOST、LOCALDM_USER_DATA
`;

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const multi = { mirror: [], header: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json' || arg === '--paused' || arg === '--delete-files') {
      flags[arg.slice(2)] = true;
      continue;
    }
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`选项 ${arg} 缺少参数`);
      i += 1;
      if (key in multi) multi[key].push(value);
      else flags[key] = value;
      continue;
    }
    positional.push(arg);
  }
  return { positional, flags, multi };
}

function parseHeaders(list) {
  const headers = {};
  for (const item of list) {
    const idx = item.indexOf(':');
    if (idx <= 0) throw new Error(`请求头格式应为 "Key: Value"：${item}`);
    headers[item.slice(0, idx).trim()] = item.slice(idx + 1).trim();
  }
  return Object.keys(headers).length ? headers : undefined;
}

function formatBytes(value) {
  const n = Number(value) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(1)} ${units[i]}`;
}

function printTask(task) {
  const progress = task.totalBytes > 0 ? `${((task.doneBytes / task.totalBytes) * 100).toFixed(1)}%` : '-';
  console.log(
    `${task.id}  ${String(task.status).padEnd(10)}  ${progress.padStart(6)}  ${formatBytes(task.doneBytes)}/${formatBytes(task.totalBytes)}  ${task.filename || task.url}`,
  );
}

async function main() {
  const { positional, flags, multi } = parseArgs(process.argv.slice(2));
  const command = positional[0] || 'help';
  if (command === 'help' || command === '--help' || command === '-h') {
    console.log(HELP);
    return;
  }
  const client = createClient({ port: flags.port, token: flags.token });
  const output = (data) => {
    if (flags.json) console.log(JSON.stringify(data, null, 2));
    return data;
  };

  switch (command) {
    case 'status': {
      const [health, stats] = await Promise.all([
        client.get('/health'),
        client.get('/stats').catch(() => null),
      ]);
      const data = output({ health, stats });
      if (!flags.json) {
        console.log(`LocalDM ${data.health.version || ''} 运行中，API 端口 ${data.health.port}`);
        if (data.stats?.stats) {
          const s = data.stats.stats;
          console.log(`任务总数 ${s.total}，下载速度 ${formatBytes(s.totalSpeedBps)}/s，已运行 ${s.uptimeSeconds}s`);
          console.log('状态分布：', Object.entries(s.byStatus || {}).map(([k, v]) => `${k}=${v}`).join(' ') || '无');
        } else if (data.stats === null) {
          console.log('（统计接口不可用或未授权）');
        }
      }
      return;
    }
    case 'list': {
      const data = output(await client.get('/tasks'));
      if (!flags.json) {
        const tasks = data.tasks || [];
        if (!tasks.length) console.log('没有任务。');
        for (const task of tasks) printTask(task);
      }
      return;
    }
    case 'add': {
      const url = positional[1];
      if (!url) throw new Error('用法：localdm add <url> [选项]');
      const body = { url };
      if (flags['save-dir']) body.saveDir = flags['save-dir'];
      if (flags.paused) body.startPaused = true;
      if (flags.priority !== undefined) body.priority = Number(flags.priority);
      if (flags.title) body.title = flags.title;
      if (multi.mirror.length) body.mirrors = multi.mirror;
      const headers = parseHeaders(multi.header);
      if (headers) body.headers = headers;
      if (flags['bt-select-files']) body.btSelectFiles = flags['bt-select-files'];
      if (flags['seed-ratio']) body.btSeedRatio = Number(flags['seed-ratio']);
      if (flags['seed-time']) body.btSeedTimeMin = Number(flags['seed-time']);
      if (flags['upload-limit']) body.btUploadLimitBps = Number(flags['upload-limit']);
      const data = output(await client.post('/tasks', body));
      if (!flags.json) {
        console.log('已添加任务：');
        printTask(data.task);
        if (data.task.ruleName) console.log(`命中规则：${data.task.ruleName}`);
      }
      return;
    }
    case 'pause':
    case 'resume':
    case 'retry': {
      const id = positional[1];
      if (!id) throw new Error(`用法：localdm ${command} <id>`);
      const data = output(await client.post(`/tasks/${encodeURIComponent(id)}/${command}`));
      if (!flags.json) printTask(data.task);
      return;
    }
    case 'remove': {
      const id = positional[1];
      if (!id) throw new Error('用法：localdm remove <id> [--delete-files]');
      const query = flags['delete-files'] ? '?deleteFiles=1' : '';
      const data = output(await client.del(`/tasks/${encodeURIComponent(id)}${query}`));
      if (!flags.json) console.log(`已删除任务 ${id}`);
      return data;
    }
    case 'rules': {
      const sub = positional[1] || 'list';
      if (sub === 'list') {
        const data = output(await client.get('/rules'));
        if (!flags.json) {
          const rules = data.rules || [];
          if (!rules.length) console.log('没有下载规则。');
          for (const rule of rules) {
            console.log(`${rule.id}  ${rule.enabled === false ? '[停用]' : '[启用]'}  ${rule.name || '(未命名)'}`);
          }
        }
        return;
      }
      if (sub === 'preview') {
        const url = positional[2];
        if (!url) throw new Error('用法：localdm rules preview <url>');
        const data = output(await client.post('/rules', { url }));
        if (!flags.json) {
          const r = data.result || {};
          console.log(r.matched ? `命中规则：${r.ruleName}（${r.ruleId}）` : '未命中任何规则');
          console.log(JSON.stringify(r, null, 2));
        }
        return;
      }
      if (sub === 'add') {
        const raw = positional[2];
        if (!raw) throw new Error('用法：localdm rules add \'<JSON 规则>\'');
        const data = output(await client.post('/rules', { rule: JSON.parse(raw) }));
        if (!flags.json) console.log(`已保存规则：${data.rule.id} ${data.rule.name || ''}`);
        return;
      }
      if (sub === 'remove') {
        const id = positional[2];
        if (!id) throw new Error('用法：localdm rules remove <id>');
        output(await client.del(`/rules/${encodeURIComponent(id)}`));
        if (!flags.json) console.log(`已删除规则 ${id}`);
        return;
      }
      if (sub === 'export') {
        const file = positional[2];
        if (!file) throw new Error('用法：localdm rules export <file>');
        const data = await client.get('/rules');
        fs.writeFileSync(file, JSON.stringify({ version: 1, rules: data.rules || [] }, null, 2), 'utf8');
        console.log(`已导出 ${data.rules?.length || 0} 条规则到 ${file}`);
        return;
      }
      if (sub === 'import') {
        const file = positional[2];
        if (!file) throw new Error('用法：localdm rules import <file>');
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        const data = output(await client.put('/rules', raw));
        if (!flags.json) console.log(`已导入 ${data.rules?.length || 0} 条规则`);
        return;
      }
      throw new Error(`未知 rules 子命令：${sub}`);
    }
    case 'plugins': {
      const sub = positional[1] || 'list';
      if (sub === 'list') {
        const data = output(await client.get('/plugins'));
        if (!flags.json) {
          const plugins = data.plugins || [];
          if (!plugins.length) console.log('未安装插件。');
          for (const p of plugins) {
            console.log(`${p.id}  v${p.version}  ${p.enabled ? '启用' : '停用'}  hooks=${(p.hooks || []).join(',')}${p.error ? `  error=${p.error}` : ''}`);
          }
        }
        return;
      }
      if (sub === 'reload') {
        const data = output(await client.post('/plugins'));
        if (!flags.json) console.log(`已重载插件：${data.plugins?.length || 0} 个`);
        return;
      }
      throw new Error(`未知 plugins 子命令：${sub}`);
    }
    case 'settings': {
      const data = output(await client.get('/settings'));
      if (!flags.json) {
        const s = { ...data.settings };
        for (const key of ['proxyPass', 'hfToken', 'hfCookie', 'webhookSecret']) {
          if (s[key]) s[key] = '***';
        }
        console.log(JSON.stringify(s, null, 2));
      }
      return;
    }
    case 'webhook-test': {
      const data = output(await client.post('/webhooks/test'));
      if (!flags.json) console.log(`Webhook 测试已发送：HTTP ${data.result?.status ?? '?'}`);
      return;
    }
    default:
      throw new Error(`未知命令：${command}\n\n${HELP}`);
  }
}

main().catch((error) => {
  if (error instanceof LocalDmApiError) console.error(error.message);
  else console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});