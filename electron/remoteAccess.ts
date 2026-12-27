/**
 * LAN pairing + phone remote-control server.
 * - Binds a separate HTTP server (default 0.0.0.0:37281) only when enabled.
 * - One-time QR pairing codes (10 min default) are exchanged for scoped,
 *   expiring bearer tokens: read < add < manage.
 * - Sessions are persisted as SHA-256 hashes only; plaintext tokens never hit disk.
 * - Default network policy rejects non-private peer IPs unless explicitly allowed.
 */

import { createHash, randomBytes, randomInt } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import QRCode from 'qrcode';
import type { AppSettings, DownloadTask } from '../shared/types';
import type {
  RemoteAccessStatus,
  RemotePairingPayload,
  RemoteScope,
  RemoteSessionInfo,
  RemoteTaskSummary,
} from '../shared/remote';
import { REMOTE_PAGE_HTML } from './remotePage';

export interface RemoteAccessDeps {
  userDataDir: string;
  getSettings: () => AppSettings;
  getTasks: () => DownloadTask[];
  addTask: (input: { url: string; title?: string; startPaused?: boolean }) => Promise<unknown>;
  pauseTask: (id: string) => Promise<void>;
  resumeTask: (id: string) => Promise<void>;
  retryTask?: (id: string) => Promise<void>;
  removeTask?: (id: string, deleteFiles: boolean) => Promise<void>;
  version: () => string;
  /** Test seam: bind address override (default 0.0.0.0). */
  host?: string;
  /** Test seam: LAN IP used in pairing URLs (default auto-detect). */
  lanIpOverride?: string;
  onAudit?: (entry: { ts: number; method: string; path: string; status: number; remote?: string; scope?: string }) => void;
  /** Test seam: fetch-like QR generator override. */
  qrDataUrl?: (text: string) => Promise<string>;
}

interface StoredSession {
  id: string;
  tokenHash: string;
  label: string;
  scope: RemoteScope;
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string;
}

interface PendingCode {
  codeHash: string;
  scope: RemoteScope;
  expiresAt: number;
  createdAt: number;
  sessionTtlMinutes: number;
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SCOPE_RANK: Record<RemoteScope, number> = { read: 1, add: 2, manage: 3 };
const SESSION_TTL_MINUTES: Record<RemoteScope, number> = { read: 1440, add: 720, manage: 120 };
const MAX_BODY = 32 * 1024;
const MAX_PENDING_CODES = 20;
const REDEEM_WINDOW_MS = 5 * 60 * 1000;
const REDEEM_MAX_ATTEMPTS = 8;

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isPrivateAddress(raw: string | undefined): boolean {
  if (!raw) return false;
  let address = raw.trim().toLowerCase();
  if (address.startsWith('::ffff:')) address = address.slice(7);
  if (address === '::1' || address === '127.0.0.1') return true;
  if (address.startsWith('127.')) return true;
  if (address.startsWith('10.')) return true;
  if (address.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(address)) return true;
  if (address.startsWith('169.254.')) return true;
  if (address.startsWith('fe80:') || address.startsWith('fc') || address.startsWith('fd')) return true;
  if (address === '::') return true;
  return false;
}

export function listLanIps(): string[] {
  const result: string[] = [];
  try {
    const interfaces = os.networkInterfaces();
    for (const entries of Object.values(interfaces)) {
      for (const item of entries || []) {
        if (item.family !== 'IPv4' || item.internal) continue;
        if (result.includes(item.address)) continue;
        result.push(item.address);
      }
    }
  } catch {
    /* ignore */
  }
  const privateFirst = result.filter((ip) => isPrivateAddress(ip));
  return [...privateFirst, ...result.filter((ip) => !isPrivateAddress(ip))];
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readBody(req: http.IncomingMessage, limit = MAX_BODY): Promise<string> {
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
      if (size > limit) {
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

export class RemoteAccessServer {
  private server: http.Server | null = null;
  private boundPort = 0;
  private readonly pending = new Map<string, PendingCode>();
  private sessions: StoredSession[] = [];
  private readonly redeemAttempts = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly deps: RemoteAccessDeps) {
    this.loadSessions();
  }

  private sessionsPath(): string {
    return path.join(this.deps.userDataDir, 'remote-sessions.json');
  }

  private loadSessions(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.sessionsPath(), 'utf8')) as unknown;
      if (!Array.isArray(raw)) return;
      const now = Date.now();
      this.sessions = raw
        .filter((item): item is StoredSession => {
          if (!item || typeof item !== 'object') return false;
          const s = item as Partial<StoredSession>;
          return (
            typeof s.id === 'string' &&
            typeof s.tokenHash === 'string' &&
            typeof s.scope === 'string' &&
            typeof s.expiresAt === 'string' &&
            Date.parse(s.expiresAt) > now
          );
        })
        .map((s) => ({ ...s }));
    } catch {
      this.sessions = [];
    }
  }

  private saveSessions(): void {
    try {
      fs.mkdirSync(this.deps.userDataDir, { recursive: true });
      const file = this.sessionsPath();
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.sessions, null, 2), 'utf8');
      fs.renameSync(tmp, file);
    } catch {
      /* session persistence is best effort */
    }
  }

  get running(): boolean {
    return this.server !== null;
  }

  get port(): number {
    return this.boundPort || this.deps.getSettings().remoteAccessPort || 37281;
  }

  private lanIps(): string[] {
    const ips = listLanIps();
    if (this.deps.lanIpOverride && !ips.includes(this.deps.lanIpOverride)) ips.unshift(this.deps.lanIpOverride);
    return ips;
  }

  lanUrls(): string[] {
    return this.lanIps().map((ip) => `http://${ip}:${this.port}/`);
  }

  status(): RemoteAccessStatus {
    const settings = this.deps.getSettings();
    return {
      enabled: settings.remoteAccessEnabled,
      running: this.running,
      port: this.port,
      lanUrls: this.lanUrls(),
      sessions: this.sessions.map((s) => this.publicSession(s)),
      pendingCodes: this.pending.size,
    };
  }

  private publicSession(s: StoredSession): RemoteSessionInfo {
    return {
      id: s.id,
      label: s.label,
      scope: s.scope,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      ...(s.lastUsedAt ? { lastUsedAt: s.lastUsedAt } : {}),
    };
  }

  async start(): Promise<number> {
    if (this.server) return this.port;
    const settings = this.deps.getSettings();
    const rawPort = Number(settings.remoteAccessPort);
    const requestedPort = rawPort === 0 ? 0 : rawPort > 0 ? Math.floor(rawPort) : 37281;
    const host = this.deps.host || '0.0.0.0';
    const server = http.createServer((req, res) => {
      void this.handle(req, res).catch((error: unknown) => {
        try {
          if (!res.headersSent) json(res, 500, { ok: false, error: 'internal_error' });
          else res.end();
        } catch {
          /* ignore */
        }
        console.error('[remote] request failed:', messageOf(error));
      });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => reject(error);
        server.once('error', onError);
        server.listen(requestedPort, host, () => {
          server.off('error', onError);
          const address = server.address();
          this.boundPort = typeof address === 'object' && address ? address.port : requestedPort;
          resolve();
        });
      });
    } catch (error) {
      this.server = null;
      this.boundPort = 0;
      throw error;
    }
    this.server = server;
    return this.port;
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      const closable = server as http.Server & { closeAllConnections?: () => void };
      closable.closeAllConnections?.();
    });
    this.boundPort = 0;
  }

  prune(): void {
    const now = Date.now();
    for (const [hash, pending] of this.pending) {
      if (pending.expiresAt <= now) this.pending.delete(hash);
    }
    const before = this.sessions.length;
    this.sessions = this.sessions.filter((s) => Date.parse(s.expiresAt) > now);
    if (this.sessions.length !== before) this.saveSessions();
  }

  async createPairing(options: {
    scope?: RemoteScope;
    ttlMinutes?: number;
    sessionMinutes?: number;
    label?: string;
  } = {}): Promise<RemotePairingPayload> {
    if (!this.running) throw new Error('局域网配对服务未启动，请先打开远程访问开关');
    this.prune();
    if (this.pending.size >= MAX_PENDING_CODES) {
      throw new Error('待使用的配对码过多，请稍后再试或撤销旧会话');
    }
    const scope: RemoteScope = options.scope === 'read' || options.scope === 'manage' ? options.scope : 'add';
    const ttlMinutes = Math.max(1, Math.min(60, Math.floor(options.ttlMinutes ?? 10)));
    const defaultSession = SESSION_TTL_MINUTES[scope];
    const sessionTtlMinutes = Math.max(
      5,
      Math.min(10080, Math.floor(options.sessionMinutes ?? defaultSession)),
    );
    let code = '';
    let codeHash = '';
    for (let attempt = 0; attempt < 10; attempt += 1) {
      code = '';
      for (let i = 0; i < 8; i += 1) code += CODE_ALPHABET[randomInt(0, CODE_ALPHABET.length)];
      codeHash = sha256Hex(code);
      if (!this.pending.has(codeHash)) break;
    }
    const now = Date.now();
    const expiresAt = new Date(now + ttlMinutes * 60_000).toISOString();
    this.pending.set(codeHash, {
      codeHash,
      scope,
      expiresAt: now + ttlMinutes * 60_000,
      createdAt: now,
      sessionTtlMinutes,
    });
    const ip = this.lanIps()[0] || '127.0.0.1';
    const url = `http://${ip}:${this.port}/pair?code=${code}`;
    let qrDataUrl = '';
    try {
      qrDataUrl = this.deps.qrDataUrl
        ? await this.deps.qrDataUrl(url)
        : await QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 1, width: 320 });
    } catch (error) {
      // Still return the code/url so the user can type it manually.
      console.error('[remote] QR generation failed:', messageOf(error));
    }
    return { code, url, qrDataUrl, scope, expiresAt, sessionTtlMinutes };
  }

  revokeSession(id: string): boolean {
    const before = this.sessions.length;
    this.sessions = this.sessions.filter((s) => s.id !== id);
    if (this.sessions.length !== before) {
      this.saveSessions();
      return true;
    }
    return false;
  }

  revokeAllSessions(): number {
    const count = this.sessions.length;
    this.sessions = [];
    this.pending.clear();
    if (count) this.saveSessions();
    return count;
  }

  private issueSession(scope: RemoteScope, label: string, ttlMinutes: number): { session: StoredSession; token: string } {
    const token = randomBytes(32).toString('hex');
    const now = Date.now();
    const session: StoredSession = {
      id: `rs-${now.toString(36)}-${randomBytes(3).toString('hex')}`,
      tokenHash: sha256Hex(token),
      label: (label || '手机').trim().slice(0, 80) || '手机',
      scope,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttlMinutes * 60_000).toISOString(),
    };
    this.sessions.push(session);
    // Keep at most 50 active sessions.
    if (this.sessions.length > 50) {
      this.sessions = this.sessions
        .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt))
        .slice(-50);
    }
    this.saveSessions();
    return { session, token };
  }

  private authenticate(req: http.IncomingMessage, url: URL): StoredSession | null {
    let token = '';
    const header = req.headers.authorization ?? '';
    if (header.startsWith('Bearer ')) token = header.slice(7).trim();
    if (!token) token = (url.searchParams.get('token') || '').trim();
    if (!token) return null;
    const hash = sha256Hex(token);
    const now = Date.now();
    this.prune();
    const session = this.sessions.find((item) => item.tokenHash === hash);
    if (!session) return null;
    if (Date.parse(session.expiresAt) <= now) return null;
    session.lastUsedAt = new Date(now).toISOString();
    return session;
  }

  private hostAllowed(hostHeader: string, boundPort: number): boolean {
    if (!hostHeader) return false;
    let parsed: URL;
    try {
      parsed = new URL(`http://${hostHeader}`);
    } catch {
      return false;
    }
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const allowed = new Set<string>(['127.0.0.1', 'localhost', '::1', ...this.lanIps().map((ip) => ip.toLowerCase())]);
    if (this.deps.host && this.deps.host !== '0.0.0.0') allowed.add(this.deps.host.toLowerCase());
    if (!allowed.has(hostname)) return false;
    const port = parsed.port ? Number(parsed.port) : 80;
    return port === boundPort;
  }

  private taskSummary(task: DownloadTask): RemoteTaskSummary {
    return {
      id: task.id,
      filename: task.filename,
      status: task.status,
      category: task.category,
      totalBytes: task.totalBytes,
      doneBytes: task.doneBytes,
      speedBps: task.speedBps,
      etaSeconds: task.etaSeconds,
      ...(task.error ? { error: String(task.error).slice(0, 200) } : {}),
    };
  }

  private checkRedeemRate(ip: string): boolean {
    const now = Date.now();
    const entry = this.redeemAttempts.get(ip);
    if (!entry || entry.resetAt <= now) {
      this.redeemAttempts.set(ip, { count: 1, resetAt: now + REDEEM_WINDOW_MS });
      return true;
    }
    if (entry.count >= REDEEM_MAX_ATTEMPTS) return false;
    entry.count += 1;
    return true;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const rawUrl = req.url ?? '/';
    let url: URL;
    try {
      url = new URL(rawUrl, `http://127.0.0.1:${this.port}`);
    } catch {
      json(res, 400, { ok: false, error: 'bad_request' });
      return;
    }
    const pathname = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method || 'GET';
    const remote = req.socket.remoteAddress || '';
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Cache-Control', 'no-store');
    let sessionForAudit: StoredSession | null = null;
    res.once('finish', () => {
      try {
        this.deps.onAudit?.({
          ts: Date.now(),
          method,
          path: pathname,
          status: res.statusCode,
          remote,
          ...(sessionForAudit ? { scope: sessionForAudit.scope } : {}),
        });
      } catch {
        /* audit best effort */
      }
    });

    const hostHeader = String(req.headers.host || '');
    if (!this.hostAllowed(hostHeader, this.port)) {
      json(res, 403, { ok: false, error: 'forbidden_host' });
      return;
    }
    const settings = this.deps.getSettings();
    if (!settings.remoteAccessAllowPublic && !isPrivateAddress(remote)) {
      json(res, 403, { ok: false, error: 'lan_only' });
      return;
    }
    const origin = String(req.headers.origin || '').trim();
    if (origin && origin.toLowerCase() !== `http://${hostHeader.toLowerCase()}`) {
      json(res, 403, { ok: false, error: 'forbidden_origin' });
      return;
    }

    if (method === 'GET' && (pathname === '/' || pathname === '/pair')) {
      const html = REMOTE_PAGE_HTML;
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html),
        'Content-Security-Policy':
          "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      });
      res.end(html);
      return;
    }

    if (method === 'GET' && pathname === '/api/health') {
      json(res, 200, { ok: true, app: 'LocalDM', version: this.deps.version() });
      return;
    }

    if (method === 'POST' && pathname === '/api/pair/redeem') {
      if (!this.checkRedeemRate(remote)) {
        json(res, 429, { ok: false, error: 'too_many_attempts' });
        return;
      }
      try {
        const body = JSON.parse((await readBody(req, 16 * 1024)) || '{}') as Record<string, unknown>;
        const code = String(body.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        const codeHash = sha256Hex(code);
        const pending = this.pending.get(codeHash);
        const now = Date.now();
        if (!code || !pending || pending.expiresAt <= now) {
          if (pending && pending.expiresAt <= now) this.pending.delete(codeHash);
          json(res, 401, { ok: false, error: 'invalid_or_expired_code' });
          return;
        }
        this.pending.delete(codeHash);
        const label = typeof body.label === 'string' ? body.label : '手机';
        const { session, token } = this.issueSession(pending.scope, label, pending.sessionTtlMinutes);
        json(res, 200, {
          ok: true,
          id: session.id,
          token,
          scope: session.scope,
          expiresAt: session.expiresAt,
        });
      } catch (error) {
        json(res, 400, { ok: false, error: messageOf(error) });
      }
      return;
    }

    if (!pathname.startsWith('/api/')) {
      json(res, 404, { ok: false, error: 'not_found' });
      return;
    }

    const session = this.authenticate(req, url);
    if (!session) {
      json(res, 401, { ok: false, error: 'unauthorized' });
      return;
    }
    sessionForAudit = session;
    const rank = SCOPE_RANK[session.scope];
    const denyScope = (needed: RemoteScope): boolean => {
      if (rank >= SCOPE_RANK[needed]) return false;
      json(res, 403, { ok: false, error: 'insufficient_scope', required: needed });
      return true;
    };

    if (method === 'GET' && (pathname === '/api/status' || pathname === '/api/session')) {
      json(res, 200, {
        ok: true,
        scope: session.scope,
        expiresAt: session.expiresAt,
        label: session.label,
        version: this.deps.version(),
        ...(pathname === '/api/status'
          ? { tasks: this.deps.getTasks().slice(0, 500).map((task) => this.taskSummary(task)) }
          : {}),
      });
      return;
    }

    if (method === 'GET' && pathname === '/api/tasks') {
      json(res, 200, { ok: true, tasks: this.deps.getTasks().slice(0, 500).map((task) => this.taskSummary(task)) });
      return;
    }

    if (method === 'POST' && pathname === '/api/tasks') {
      if (denyScope('add')) return;
      if (settings.apiReadOnly) {
        json(res, 403, { ok: false, error: 'read_only' });
        return;
      }
      try {
        const body = JSON.parse((await readBody(req)) || '{}') as Record<string, unknown>;
        const targetUrl = String(body.url || '').trim();
        if (!targetUrl || targetUrl.length > 4096) throw new Error('invalid url');
        let parsed: URL;
        try {
          parsed = new URL(targetUrl);
        } catch {
          throw new Error('invalid url');
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          throw new Error('only http/https urls are accepted');
        }
        if (parsed.username || parsed.password) throw new Error('url with credentials is not accepted');
        const title = typeof body.title === 'string' ? body.title.trim().slice(0, 200) : undefined;
        const task = await this.deps.addTask({ url: targetUrl, title, startPaused: body.startPaused === true });
        const summary = task && typeof task === 'object' && 'id' in (task as Record<string, unknown>)
          ? this.taskSummary(task as DownloadTask)
          : task;
        json(res, 200, { ok: true, task: summary });
      } catch (error) {
        json(res, 400, { ok: false, error: messageOf(error) });
      }
      return;
    }

    const actionMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/(pause|resume|retry)$/);
    if (actionMatch && method === 'POST') {
      if (denyScope('manage')) return;
      if (settings.apiReadOnly) {
        json(res, 403, { ok: false, error: 'read_only' });
        return;
      }
      let id: string;
      try {
        id = decodeURIComponent(actionMatch[1]);
      } catch {
        json(res, 400, { ok: false, error: 'bad_request' });
        return;
      }
      const taskId = id;
      const exists = this.deps.getTasks().some((task) => task.id === taskId);
      if (!exists) {
        json(res, 404, { ok: false, error: 'task_not_found' });
        return;
      }
      try {
        if (actionMatch[2] === 'pause') await this.deps.pauseTask(taskId);
        else if (actionMatch[2] === 'resume') await this.deps.resumeTask(taskId);
        else {
          if (!this.deps.retryTask) throw new Error('retry is not supported');
          await this.deps.retryTask(taskId);
        }
        const updated = this.deps.getTasks().find((task) => task.id === taskId);
        json(res, 200, { ok: true, ...(updated ? { task: this.taskSummary(updated) } : {}) });
      } catch (error) {
        json(res, 400, { ok: false, error: messageOf(error) });
      }
      return;
    }

    const deleteMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
    if (deleteMatch && method === 'DELETE') {
      if (denyScope('manage')) return;
      if (settings.apiReadOnly) {
        json(res, 403, { ok: false, error: 'read_only' });
        return;
      }
      if (!this.deps.removeTask) {
        json(res, 404, { ok: false, error: 'not_implemented' });
        return;
      }
      let id: string;
      try {
        id = decodeURIComponent(deleteMatch[1]);
      } catch {
        json(res, 400, { ok: false, error: 'bad_request' });
        return;
      }
      const exists = this.deps.getTasks().some((task) => task.id === id);
      if (!exists) {
        json(res, 404, { ok: false, error: 'task_not_found' });
        return;
      }
      try {
        // Remote removal only drops the task record; local downloaded files are never deleted remotely.
        await this.deps.removeTask(id, false);
        json(res, 200, { ok: true });
      } catch (error) {
        json(res, 400, { ok: false, error: messageOf(error) });
      }
      return;
    }

    json(res, 404, { ok: false, error: 'not_found' });
  }
}