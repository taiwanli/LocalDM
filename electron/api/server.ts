import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { CapturePayload } from '../../shared/types';
import { CAPTURE_PATH, parseCaptureBody } from './protocol';

export interface LocalApiTaskHandlers {
  list: () => unknown[];
  get: (id: string) => unknown | undefined;
  create: (body: {
    url: string;
    headers?: Record<string, string>;
    title?: string;
    suggestedFilename?: string;
    category?: string;
    priority?: 0 | 1 | 2;
    expectedSha256?: string;
    saveDir?: string;
    mediaQuality?: 'best' | '2160' | '1440' | '1080' | '720' | '480' | 'audio';
    startPaused?: boolean;
    scheduledAt?: string;
    mediaSubtitles?: boolean;
    mediaThumbnail?: boolean;
    mediaAudioFormat?: '' | 'mp3' | 'm4a' | 'opus' | 'flac' | 'wav';
    repeatRule?: 'none' | 'daily' | 'weekdays' | 'weekly';
    repeatWeekday?: number;
    repeatTime?: string;
    repeatCatchUp?: boolean;
    mirrors?: string[];
    btSelectFiles?: string;
    btSeedRatio?: number;
    btSeedTimeMin?: number;
    btUploadLimitBps?: number;
  }) => Promise<unknown>;
  pause: (id: string) => Promise<void>;
  resume: (id: string) => Promise<void>;
  retry?: (id: string) => Promise<unknown>;
  remove: (id: string, deleteFiles: boolean) => Promise<void>;
}

export interface LocalApiSettingsHandlers {
  get: () => unknown;
  update: (partial: Record<string, unknown>) => Promise<unknown>;
}

export interface LocalApiDeps {
  port: number;
  token: string;
  /** Dynamic token getter so rotation takes effect without rebinding the server. */
  getToken?: () => string;
  /** When true, non-health endpoints require Bearer token. Capture still allows loopback fallback. */
  requireToken: boolean;
  /** Reject all mutating requests when true (read-only mode). */
  getReadOnly?: () => boolean;
  /** Optional access log sink (called once per finished response). */
  onAudit?: (entry: { ts: number; method: string; path: string; status: number }) => void;
  onCapture: (payload: CapturePayload) => Promise<unknown>;
  tasks: LocalApiTaskHandlers;
  settings?: LocalApiSettingsHandlers;
  /** Exposed on GET /health so the extension can follow desktop system-takeover. */
  getSystemTakeoverEnabled?: () => boolean;
  /** Dynamic version of requireToken (settings can change while the server runs). */
  getRequireToken?: () => boolean;
  /** Aggregate counters for dashboard/CLI use. */
  stats?: () => unknown;
  /** External tool availability list. */
  tools?: () => Promise<unknown> | unknown;
  version?: () => string;
  /** Automation rules CRUD/preview for CLI/MCP. */
  rules?: {
    list: () => unknown[];
    save: (rule: unknown) => unknown;
    remove: (id: string) => boolean;
    saveAll: (rules: unknown) => unknown;
    preview: (url: string, source?: string) => unknown;
  };
  /** Local sandboxed plugins list/reload. */
  plugins?: {
    list: () => unknown[];
    reload: () => unknown[];
  };
  /** Dispatch a test webhook (resolves with delivery result). */
  testWebhook?: () => Promise<unknown>;
}

const MEDIA_QUALITIES = new Set(['best', '2160', '1440', '1080', '720', '480', 'audio']);
const AUDIO_FORMATS = new Set(['', 'mp3', 'm4a', 'opus', 'flac', 'wav']);
const REPEAT_RULES = new Set(['none', 'daily', 'weekdays', 'weekly']);

function parseOptionalBool(value: unknown): boolean | undefined {
  if (value === true || value === 'true' || value === 1 || value === '1') return true;
  if (value === false || value === 'false' || value === 0 || value === '0') return false;
  return undefined;
}

function parseOptionalPriority(value: unknown): 0 | 1 | 2 | undefined {
  if (value === 0 || value === 1 || value === 2) return value;
  if (value === '0' || value === '1' || value === '2') return Number(value) as 0 | 1 | 2;
  return undefined;
}

const MAX_BODY = 256 * 1024;
/** Only extension pages may call the local API from a browser context. */
const EXTENSION_ORIGIN = /^(chrome|moz)-extension:\/\/[A-Za-z0-9-]+$/i;

function safeDecode(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

export class LocalApiServer {
  private server: http.Server | null = null;
  private boundPort = 0;

  constructor(private deps: LocalApiDeps) {}

  get port(): number {
    return this.boundPort || this.deps.port;
  }

  get endpoint(): string {
    return `http://127.0.0.1:${this.port}${CAPTURE_PATH}`;
  }

  private tokenFromRequest(req: http.IncomingMessage): string {
    const header = req.headers.authorization ?? '';
    if (header.startsWith('Bearer ')) return header.slice(7).trim();
    try {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${this.port}`);
      return (url.searchParams.get('token') || '').trim();
    } catch {
      return '';
    }
  }

  private tokenMatches(presented: string): boolean {
    const expected = (this.deps.getToken ? this.deps.getToken() : this.deps.token) || '';
    if (!presented || !expected) return false;
    const a = Buffer.from(presented, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  }

  private isAuthorized(req: http.IncomingMessage, mode: 'strict' | 'capture'): boolean {
    const presented = this.tokenFromRequest(req);
    if (presented && this.tokenMatches(presented)) return true;
    if (mode === 'capture') {
      // Personal-use default: loopback capture works without token so extension can cold-start.
      return true;
    }
    const requireToken = this.deps.getRequireToken
      ? this.deps.getRequireToken()
      : this.deps.requireToken;
    if (!requireToken) return true;
    return false;
  }

  async start(): Promise<number> {
    if (this.server) return this.port;
    const server = http.createServer((req, res) => {
      // Never let a malformed request (bad URI/encoding) turn into an unhandled rejection.
      void this.handle(req, res).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        try {
          if (!res.headersSent) this.json(res, 500, { ok: false, error: 'internal_error' });
          else res.end();
        } catch {
          /* socket already gone */
        }
        console.error(`[LocalApi] request failed: ${message}`);
      });
    });
    this.server = server;
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        server.once('error', onError);
        server.listen(this.deps.port, '127.0.0.1', () => {
          server.off('error', onError);
          const address = server.address();
          this.boundPort = typeof address === 'object' && address ? address.port : this.deps.port;
          resolve();
        });
      });
    } catch (error) {
      // Leave the object reusable: a failed bind must not look like a running server.
      this.server = null;
      this.boundPort = 0;
      throw error;
    }
    return this.port;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      // Node 18.2+: drop keep-alive sockets so shutdown never hangs.
      const closable = server as http.Server & { closeAllConnections?: () => void };
      closable.closeAllConnections?.();
    });
    this.boundPort = 0;
  }

  private json(res: http.ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  private async readBody(req: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      let settled = false;
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      req.on('data', (chunk: Buffer) => {
        if (settled) return;
        size += chunk.length;
        if (size > MAX_BODY) {
          fail(new Error('body too large'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (settled) return;
        settled = true;
        resolve(Buffer.concat(chunks).toString('utf8'));
      });
      req.on('error', (error) => fail(error));
      req.on('aborted', () => fail(new Error('request aborted')));
    });
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const rawUrl = req.url ?? '/';
    let url: URL;
    try {
      url = new URL(rawUrl, `http://127.0.0.1:${this.port}`);
    } catch {
      this.json(res, 400, { ok: false, error: 'bad_request' });
      return;
    }
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method || 'GET';
    res.once('finish', () => {
      try {
        this.deps.onAudit?.({ ts: Date.now(), method, path: pathname, status: res.statusCode });
      } catch {
        /* audit logging is best effort */
      }
    });

    // Anti DNS-rebinding: a loopback service must only answer to loopback Host names.
    const hostHeader = String(req.headers.host || '').toLowerCase();
    const loopbackHosts = new Set([
      `127.0.0.1:${this.port}`,
      `localhost:${this.port}`,
      `[::1]:${this.port}`,
    ]);
    if (hostHeader && !loopbackHosts.has(hostHeader)) {
      this.json(res, 403, { ok: false, error: 'forbidden_host' });
      return;
    }

    // CORS: only browser-extension origins are allowed. Plain web pages (http/https/file/null)
    // could otherwise drive-by POST /capture or rewrite settings on the user's machine.
    const origin = String(req.headers.origin || '').trim();
    const extensionOrigin = origin && EXTENSION_ORIGIN.test(origin) ? origin : '';
    if (extensionOrigin) {
      res.setHeader('Access-Control-Allow-Origin', extensionOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    }
    if (origin && !extensionOrigin) {
      this.json(res, 403, { ok: false, error: 'forbidden_origin' });
      return;
    }
    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Read-only mode: allow safe method inspection only; reject every mutation.
    if (this.deps.getReadOnly?.() && method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      this.json(res, 403, { ok: false, error: 'read_only' });
      return;
    }

    if (method === 'GET' && pathname === '/health') {
      this.json(res, 200, {
        ok: true,
        app: 'LocalDM',
        version: this.deps.version?.(),
        port: this.port,
        systemTakeoverEnabled: Boolean(this.deps.getSystemTakeoverEnabled?.()),
      });
      return;
    }

    if (method === 'GET' && pathname === '/stats') {
      if (!this.isAuthorized(req, 'strict')) {
        this.json(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      if (!this.deps.stats) {
        this.json(res, 404, { ok: false, error: 'not_implemented' });
        return;
      }
      this.json(res, 200, { ok: true, stats: this.deps.stats(), ts: Date.now() });
      return;
    }

    if (method === 'GET' && pathname === '/tools') {
      if (!this.isAuthorized(req, 'strict')) {
        this.json(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      if (!this.deps.tools) {
        this.json(res, 404, { ok: false, error: 'not_implemented' });
        return;
      }
      const tools = await this.deps.tools();
      this.json(res, 200, { ok: true, tools });
      return;
    }

    if (method === 'GET' && (pathname === '/tasks' || pathname === '/events')) {
      if (!this.isAuthorized(req, 'strict')) {
        this.json(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      const tasks = this.deps.tasks.list();
      this.json(res, 200, { ok: true, tasks, ts: Date.now() });
      return;
    }

    const taskMatch = pathname.match(/^\/tasks\/([^/]+)$/);
    if (taskMatch) {
      const taskId = safeDecode(taskMatch[1]);
      if (taskId === null) {
        this.json(res, 400, { ok: false, error: 'bad_request' });
        return;
      }
      if (!this.isAuthorized(req, 'strict')) {
        this.json(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      if (method === 'GET') {
        const task = this.deps.tasks.get(taskId);
        if (!task) {
          this.json(res, 404, { ok: false, error: 'task_not_found' });
          return;
        }
        this.json(res, 200, { ok: true, task });
        return;
      }
      if (method === 'DELETE') {
        const deleteFiles = url.searchParams.get('deleteFiles') === '1';
        await this.deps.tasks.remove(taskId, deleteFiles);
        this.json(res, 200, { ok: true });
        return;
      }
    }

    const actionMatch = pathname.match(/^\/tasks\/([^/]+)\/(pause|resume|retry)$/);
    if (actionMatch && method === 'POST') {
      const taskId = safeDecode(actionMatch[1]);
      if (taskId === null) {
        this.json(res, 400, { ok: false, error: 'bad_request' });
        return;
      }
      const action = actionMatch[2] as 'pause' | 'resume' | 'retry';
      if (!this.isAuthorized(req, 'strict')) {
        this.json(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      const task = this.deps.tasks.get(taskId);
      if (!task) {
        this.json(res, 404, { ok: false, error: 'task_not_found' });
        return;
      }
      if (action === 'pause') await this.deps.tasks.pause(taskId);
      else if (action === 'resume') await this.deps.tasks.resume(taskId);
      else {
        if (!this.deps.tasks.retry) {
          this.json(res, 404, { ok: false, error: 'not_implemented' });
          return;
        }
        await this.deps.tasks.retry(taskId);
      }
      this.json(res, 200, { ok: true, task: this.deps.tasks.get(taskId) });
      return;
    }

    if (pathname === '/tasks' && method === 'POST') {
      if (!this.isAuthorized(req, 'strict')) {
        this.json(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      try {
        const body = JSON.parse((await this.readBody(req)) || '{}') as Record<string, unknown>;
        const urlValue = String(body.url || '');
        const qualityRaw = body.mediaQuality ? String(body.mediaQuality) : undefined;
        const scheduledRaw = body.scheduledAt ? String(body.scheduledAt) : undefined;
        if (scheduledRaw && !Number.isFinite(Date.parse(scheduledRaw))) {
          throw new Error('invalid scheduledAt');
        }
        const audioFormatRaw = body.mediaAudioFormat !== undefined ? String(body.mediaAudioFormat) : undefined;
        const repeatRuleRaw = body.repeatRule !== undefined ? String(body.repeatRule) : undefined;
        const repeatTimeRaw = body.repeatTime !== undefined ? String(body.repeatTime) : undefined;
        if (repeatTimeRaw && !/^([01]?\d|2[0-3]):[0-5]\d$/.test(repeatTimeRaw)) {
          throw new Error('invalid repeatTime');
        }
        const task = await this.deps.tasks.create({
          url: urlValue,
          headers: (body.headers as Record<string, string> | undefined) || undefined,
          title: body.title ? String(body.title) : undefined,
          suggestedFilename: body.suggestedFilename
            ? String(body.suggestedFilename)
            : undefined,
          category: body.category ? String(body.category) : undefined,
          priority: parseOptionalPriority(body.priority),
          expectedSha256: body.expectedSha256 ? String(body.expectedSha256) : undefined,
          saveDir: body.saveDir ? String(body.saveDir) : undefined,
          mediaQuality:
            qualityRaw && MEDIA_QUALITIES.has(qualityRaw)
              ? (qualityRaw as 'best' | '2160' | '1440' | '1080' | '720' | '480' | 'audio')
              : undefined,
          startPaused: body.startPaused === true || body.startPaused === 'true' || body.startPaused === 1,
          scheduledAt: scheduledRaw && Number.isFinite(Date.parse(scheduledRaw)) ? new Date(scheduledRaw).toISOString() : undefined,
          mediaSubtitles: parseOptionalBool(body.mediaSubtitles),
          mediaThumbnail: parseOptionalBool(body.mediaThumbnail),
          mediaAudioFormat:
            audioFormatRaw !== undefined && AUDIO_FORMATS.has(audioFormatRaw)
              ? (audioFormatRaw as '' | 'mp3' | 'm4a' | 'opus' | 'flac' | 'wav')
              : undefined,
          repeatRule:
            repeatRuleRaw !== undefined && REPEAT_RULES.has(repeatRuleRaw)
              ? (repeatRuleRaw as 'none' | 'daily' | 'weekdays' | 'weekly')
              : undefined,
          repeatWeekday: typeof body.repeatWeekday === 'number' ? body.repeatWeekday : undefined,
          repeatTime: repeatTimeRaw,
          repeatCatchUp: parseOptionalBool(body.repeatCatchUp),
          mirrors: Array.isArray(body.mirrors)
            ? body.mirrors.filter((item): item is string => typeof item === 'string').slice(0, 8)
            : undefined,
          btSelectFiles: body.btSelectFiles ? String(body.btSelectFiles).slice(0, 120) : undefined,
          btSeedRatio: Number.isFinite(Number(body.btSeedRatio)) && Number(body.btSeedRatio) > 0
            ? Number(body.btSeedRatio)
            : undefined,
          btSeedTimeMin: Number.isFinite(Number(body.btSeedTimeMin)) && Number(body.btSeedTimeMin) > 0
            ? Number(body.btSeedTimeMin)
            : undefined,
          btUploadLimitBps: Number.isFinite(Number(body.btUploadLimitBps)) && Number(body.btUploadLimitBps) > 0
            ? Math.floor(Number(body.btUploadLimitBps))
            : undefined,
        });
        this.json(res, 200, { ok: true, task });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.json(res, 400, { ok: false, error: message });
      }
      return;
    }

    if (pathname === CAPTURE_PATH && method === 'POST') {
      if (!this.isAuthorized(req, 'capture')) {
        this.json(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      try {
        const payload = parseCaptureBody(await this.readBody(req));
        const task = await this.deps.onCapture(payload);
        this.json(res, 200, { ok: true, task });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.json(res, 400, { ok: false, error: message });
      }
      return;
    }

    if (pathname === '/rules') {
      if (!this.deps.rules) {
        this.json(res, 404, { ok: false, error: 'not_implemented' });
        return;
      }
      if (!this.isAuthorized(req, 'strict')) {
        this.json(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      if (method === 'GET') {
        this.json(res, 200, { ok: true, rules: this.deps.rules.list() });
        return;
      }
      if (method === 'PUT') {
        try {
          const body = JSON.parse((await this.readBody(req)) || '{}');
          const rules = Array.isArray(body) ? body : body.rules;
          this.json(res, 200, { ok: true, rules: this.deps.rules.saveAll(rules) });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.json(res, 400, { ok: false, error: message });
        }
        return;
      }
      if (method === 'POST') {
        try {
          const body = JSON.parse((await this.readBody(req)) || '{}') as Record<string, unknown>;
          if (body.url) {
            const result = this.deps.rules.preview(String(body.url), body.source ? String(body.source) : undefined);
            this.json(res, 200, { ok: true, result });
            return;
          }
          const result = this.deps.rules.save(body.rule || body);
          this.json(res, 200, { ok: true, ...(result as Record<string, unknown>) });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.json(res, 400, { ok: false, error: message });
        }
        return;
      }
    }

    const ruleMatch = pathname.match(/^\/rules\/([^/]+)$/);
    if (ruleMatch && method === 'DELETE') {
      if (!this.deps.rules) {
        this.json(res, 404, { ok: false, error: 'not_implemented' });
        return;
      }
      if (!this.isAuthorized(req, 'strict')) {
        this.json(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      const id = safeDecode(ruleMatch[1]);
      if (id === null) {
        this.json(res, 400, { ok: false, error: 'bad_request' });
        return;
      }
      const removed = this.deps.rules.remove(id);
      this.json(res, removed ? 200 : 404, { ok: removed, error: removed ? undefined : 'rule_not_found' });
      return;
    }

    if (pathname === '/plugins') {
      if (!this.deps.plugins) {
        this.json(res, 404, { ok: false, error: 'not_implemented' });
        return;
      }
      if (!this.isAuthorized(req, 'strict')) {
        this.json(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      if (method === 'GET') {
        this.json(res, 200, { ok: true, plugins: this.deps.plugins.list() });
        return;
      }
      if (method === 'POST') {
        this.json(res, 200, { ok: true, plugins: this.deps.plugins.reload() });
        return;
      }
    }

    if (pathname === '/webhooks/test' && method === 'POST') {
      if (!this.isAuthorized(req, 'strict')) {
        this.json(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      if (!this.deps.testWebhook) {
        this.json(res, 404, { ok: false, error: 'not_implemented' });
        return;
      }
      try {
        const result = await this.deps.testWebhook();
        this.json(res, 200, { ok: true, result });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.json(res, 502, { ok: false, error: message });
      }
      return;
    }

    if (pathname === '/settings') {
      if (!this.deps.settings) {
        this.json(res, 404, { ok: false, error: 'not_implemented' });
        return;
      }
      if (!this.isAuthorized(req, 'strict')) {
        this.json(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      if (method === 'GET') {
        this.json(res, 200, { ok: true, settings: this.deps.settings.get() });
        return;
      }
      if (method === 'PUT') {
        try {
          const body = JSON.parse((await this.readBody(req)) || '{}') as Record<string, unknown>;
          const settings = await this.deps.settings.update(body);
          this.json(res, 200, { ok: true, settings });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.json(res, 400, { ok: false, error: message });
        }
        return;
      }
    }

    this.json(res, 404, { ok: false, error: 'not_found' });
  }
}
