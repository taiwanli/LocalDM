/** Outbound webhook payload/signing/delivery helpers (no Electron dependency for testability). */

import { createHmac } from 'node:crypto';
import type { DownloadTask } from '../shared/types';

export type WebhookEvent = 'added' | 'completed' | 'failed' | 'paused' | 'cancelled';

export interface WebhookPayload {
  event: WebhookEvent;
  app: 'LocalDM';
  timestamp: string;
  task: {
    id: string;
    url: string;
    filename: string;
    status: string;
    category: string;
    savePath: string;
    totalBytes: number;
    doneBytes: number;
    error?: string;
    ruleId?: string;
    sha256?: string;
  };
}

export function buildWebhookPayload(event: WebhookEvent, task: DownloadTask): WebhookPayload {
  return {
    event,
    app: 'LocalDM',
    timestamp: new Date().toISOString(),
    task: {
      id: task.id,
      url: task.url,
      filename: task.filename,
      status: task.status,
      category: task.category,
      savePath: task.savePath,
      totalBytes: task.totalBytes,
      doneBytes: task.doneBytes,
      ...(task.error ? { error: task.error } : {}),
      ...(task.ruleId ? { ruleId: task.ruleId } : {}),
      ...(task.sha256 ? { sha256: task.sha256 } : {}),
    },
  };
}

export function signWebhookBody(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

export function eventEnabled(eventsSetting: string | undefined, event: WebhookEvent): boolean {
  const list = String(eventsSetting || '')
    .split(/[\r\n,;]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  if (!list.length) return event === 'completed' || event === 'failed';
  return list.includes('*') || list.includes('all') || list.includes(event);
}

export function isValidWebhookUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export interface WebhookDeliveryOptions {
  url: string;
  secret?: string;
  event: WebhookEvent;
  task: DownloadTask;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export async function deliverWebhook(options: WebhookDeliveryOptions): Promise<{ status: number; body: string }> {
  if (!isValidWebhookUrl(options.url)) throw new Error('[webhook] URL must be http(s)');
  const payload = buildWebhookPayload(options.event, options.task);
  const body = JSON.stringify(payload);
  const timestamp = String(Date.now());
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'LocalDM-Webhook/1.0',
    'X-LocalDM-Event': options.event,
    'X-LocalDM-Timestamp': timestamp,
  };
  if (options.secret) headers['X-LocalDM-Signature'] = signWebhookBody(options.secret, timestamp, body);
  const fetchImpl = options.fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 8000);
  try {
    const res = await fetchImpl(options.url, {
      method: 'POST',
      headers,
      body,
      signal: controller.signal,
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) throw new Error(`[webhook] HTTP ${res.status} ${text.slice(0, 200)}`);
    return { status: res.status, body: text.slice(0, 500) };
  } finally {
    clearTimeout(timer);
  }
}