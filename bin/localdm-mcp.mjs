#!/usr/bin/env node
/**
 * LocalDM MCP server (stdio, newline-delimited JSON-RPC 2.0).
 * Exposes LocalDM's local HTTP API as MCP tools for AI clients.
 */

import readline from 'node:readline';
import { createClient, LocalDmApiError } from './localdm-client.mjs';

const SERVER_INFO = { name: 'localdm-mcp', version: '2.0.0' };
const client = createClient({
  port: process.env.LOCALDM_PORT,
  token: process.env.LOCALDM_TOKEN,
});

const TASK_ID_SCHEMA = {
  type: 'object',
  properties: { id: { type: 'string', description: 'LocalDM 任务 ID' } },
  required: ['id'],
  additionalProperties: false,
};

const TOOLS = [
  {
    name: 'localdm_status',
    description: '查看 LocalDM 运行状态、版本与任务统计',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => (await client.get('/stats')).stats,
  },
  {
    name: 'localdm_list_tasks',
    description: '列出 LocalDM 中全部下载任务（含状态、进度、保存路径）',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => (await client.get('/tasks')).tasks,
  },
  {
    name: 'localdm_get_task',
    description: '按 ID 查询单个下载任务',
    inputSchema: TASK_ID_SCHEMA,
    handler: async (args) => (await client.get(`/tasks/${encodeURIComponent(args.id)}`)).task,
  },
  {
    name: 'localdm_add_task',
    description: '新增下载任务，支持 HTTP/HTTPS/FTP/FTPS/SFTP/WebDAV、磁力与种子',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '下载地址' },
        saveDir: { type: 'string' },
        title: { type: 'string' },
        startPaused: { type: 'boolean' },
        priority: { type: 'number', description: '0 高 / 1 普通 / 2 低' },
        mirrors: { type: 'array', items: { type: 'string' }, description: '备用镜像 URL' },
        btSelectFiles: { type: 'string', description: 'BT 文件选择，如 1,3-5' },
        btSeedRatio: { type: 'number' },
        btSeedTimeMin: { type: 'number' },
        btUploadLimitBps: { type: 'number' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    handler: async (args) => (await client.post('/tasks', args)).task,
  },
  ...['pause', 'resume', 'retry'].map((action) => ({
    name: `localdm_${action}_task`,
    description: `${action === 'pause' ? '暂停' : action === 'resume' ? '继续' : '重试'}指定下载任务`,
    inputSchema: TASK_ID_SCHEMA,
    handler: async (args) =>
      (await client.post(`/tasks/${encodeURIComponent(args.id)}/${action}`)).task,
  })),
  {
    name: 'localdm_remove_task',
    description: '删除下载任务，可选同时删除已下载文件',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        deleteFiles: { type: 'boolean', description: '是否同时删除本地文件' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async (args) => {
      await client.del(`/tasks/${encodeURIComponent(args.id)}${args.deleteFiles ? '?deleteFiles=1' : ''}`);
      return { removed: true, id: args.id };
    },
  },
  {
    name: 'localdm_list_rules',
    description: '列出下载规则引擎中的全部规则',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => (await client.get('/rules')).rules,
  },
  {
    name: 'localdm_preview_rule',
    description: '预览某个 URL 会命中哪条下载规则及最终动作',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string' }, source: { type: 'string' } },
      required: ['url'],
      additionalProperties: false,
    },
    handler: async (args) => (await client.post('/rules', args)).result,
  },
  {
    name: 'localdm_save_rule',
    description: '新增或更新一条下载规则（传入完整规则对象）',
    inputSchema: {
      type: 'object',
      properties: { rule: { type: 'object', description: '规则对象，至少包含一个匹配条件和一个动作' } },
      required: ['rule'],
      additionalProperties: false,
    },
    handler: async (args) => (await client.post('/rules', { rule: args.rule })).rule,
  },
  {
    name: 'localdm_remove_rule',
    description: '按 ID 删除下载规则',
    inputSchema: TASK_ID_SCHEMA,
    handler: async (args) => {
      await client.del(`/rules/${encodeURIComponent(args.id)}`);
      return { removed: true, id: args.id };
    },
  },
  {
    name: 'localdm_get_settings',
    description: '读取 LocalDM 设置（敏感字段由主进程脱敏策略保护）',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => (await client.get('/settings')).settings,
  },
  {
    name: 'localdm_list_plugins',
    description: '列出本地沙箱插件及其状态（API v2 插件含权限与运行统计）',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => (await client.get('/plugins')).plugins,
  },
  {
    name: 'localdm_set_plugin_enabled',
    description: '启用或停用一个本地插件（不改动插件清单文件）',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, enabled: { type: 'boolean' } },
      required: ['id', 'enabled'],
      additionalProperties: false,
    },
    handler: async (args) =>
      (await client.post(`/plugins/${encodeURIComponent(args.id)}/enable`, { enabled: args.enabled })).plugins,
  },
  {
    name: 'localdm_update_settings',
    description: '更新 LocalDM 设置（只传需要修改的字段；保存前校验站点请求头等）',
    inputSchema: {
      type: 'object',
      properties: { partial: { type: 'object', description: '要更新的设置字段对象' } },
      required: ['partial'],
      additionalProperties: false,
    },
    handler: async (args) => (await client.put('/settings', args.partial)).settings,
  },
  {
    name: 'localdm_move_task',
    description: '将排队中的任务上移或下移一位',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, direction: { type: 'string', enum: ['up', 'down'] } },
      required: ['id', 'direction'],
      additionalProperties: false,
    },
    handler: async (args) =>
      (await client.post(`/tasks/${encodeURIComponent(args.id)}/move`, { direction: args.direction })).task,
  },
  {
    name: 'localdm_reorder_task',
    description: '队列拖拽重排：把任务移到目标排队任务之前',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, targetTaskId: { type: 'string' } },
      required: ['id', 'targetTaskId'],
      additionalProperties: false,
    },
    handler: async (args) =>
      (await client.post(`/tasks/${encodeURIComponent(args.id)}/reorder`, { targetTaskId: args.targetTaskId })).task,
  },
  {
    name: 'localdm_batch_update_tasks',
    description: '批量修改任务优先级/分类/保存目录（排队任务才能改保存目录）',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' } },
        priority: { type: 'number' },
        category: { type: 'string' },
        saveDir: { type: 'string' },
      },
      required: ['ids'],
      additionalProperties: false,
    },
    handler: async (args) => {
      const patch = {};
      if (args.priority !== undefined) patch.priority = args.priority;
      if (args.category !== undefined) patch.category = args.category;
      if (args.saveDir !== undefined) patch.saveDir = args.saveDir;
      return client.post('/tasks/batch', { ids: args.ids, patch });
    },
  },
  {
    name: 'localdm_wait_task',
    description: '等待任务完成；失败、取消或超时会返回错误',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        timeoutSec: { type: 'number', description: '最长等待秒数，默认 120' },
      },
      required: ['id'],
      additionalProperties: false,
    },
    handler: async (args) => {
      const timeoutSec = Math.max(1, Math.min(600, Number(args.timeoutSec ?? 120) || 120));
      const deadline = Date.now() + timeoutSec * 1000;
      let last = null;
      while (Date.now() <= deadline) {
        last = (await client.get(`/tasks/${encodeURIComponent(args.id)}`)).task;
        if (last && ['completed', 'failed', 'cancelled', 'paused'].includes(last.status)) break;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if (!last) throw new Error(`未找到任务 ${args.id}`);
      if (last.status === 'completed') return last;
      throw new Error(`任务 ${args.id} 结束状态：${last.status}${last.error ? `（${last.error}）` : ''}`);
    },
  },
  {
    name: 'localdm_list_webhook_deliveries',
    description: '查看 Webhook 持久化投递历史（含重试次数与错误）',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => (await client.get('/webhooks/deliveries')).deliveries,
  },
  {
    name: 'localdm_replay_webhook_delivery',
    description: '手动重放一条 Webhook 投递记录',
    inputSchema: TASK_ID_SCHEMA,
    handler: async (args) => (await client.post(`/webhooks/deliveries/${encodeURIComponent(args.id)}/replay`)).delivery,
  },
  {
    name: 'localdm_test_webhook',
    description: '使用当前设置发送一条测试 Webhook',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => (await client.post('/webhooks/test')).result,
  },
  {
    name: 'localdm_reorder_rules',
    description: '按给定 ID 顺序重排下载规则（前面的先匹配）',
    inputSchema: {
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string' } } },
      required: ['ids'],
      additionalProperties: false,
    },
    handler: async (args) => (await client.post('/rules/reorder', { ids: args.ids })).rules,
  },
  {
    name: 'localdm_list_rule_hits',
    description: '查看最近的下载规则命中记录',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => (await client.get('/rules/hits')).hits,
  },
  {
    name: 'localdm_run_cleanup',
    description: '立即清理超过保留期的已完成/已取消任务',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => (await client.post('/maintenance/cleanup')).result,
  },
];

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

async function handle(message) {
  const { id, method, params } = message || {};
  const isNotification = id === undefined || id === null;
  if (method === 'notifications/initialized' || method === 'initialized') return;
  if (method === 'initialize') {
    reply(id, {
      protocolVersion: params?.protocolVersion || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    });
    return;
  }
  if (method === 'ping') {
    reply(id, {});
    return;
  }
  if (method === 'tools/list') {
    reply(id, {
      tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    });
    return;
  }
  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments || {};
    const tool = TOOLS.find((item) => item.name === name);
    if (!tool) {
      replyError(id, -32602, `未知工具：${name}`);
      return;
    }
    if (typeof args !== 'object' || Array.isArray(args)) {
      replyError(id, -32602, 'arguments 必须是对象');
      return;
    }
    for (const key of tool.inputSchema.required || []) {
      if (args[key] === undefined || args[key] === '') {
        reply(id, {
          content: [{ type: 'text', text: `参数 ${key} 为必填项` }],
          isError: true,
        });
        return;
      }
    }
    try {
      const result = await tool.handler(args);
      reply(id, {
        content: [{ type: 'text', text: JSON.stringify(result ?? null, null, 2) }],
        isError: false,
      });
    } catch (error) {
      const text = error instanceof LocalDmApiError ? error.message : error instanceof Error ? error.message : String(error);
      reply(id, { content: [{ type: 'text', text }], isError: true });
    }
    return;
  }
  if (isNotification) return;
  replyError(id, -32601, `Method not found: ${method}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    replyError(null, -32700, 'Parse error');
    return;
  }
  void handle(message);
});