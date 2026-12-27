import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { normalizeRule, resolveRule, type DownloadRule } from '../shared/rules';
import { filenameFromUrl, prepareProtocolSource } from '../shared/url';
import { buildProtocolAria2Args, isProtocolDownloadUrl } from '../electron/engine/protocolEngine';
import {
  buildAria2Args,
  buildBtRpcTaskOptions,
  countBitfieldPieces,
  normalizeSelectFiles,
} from '../electron/engine/torrentEngine';
import {
  fetchTrackerSubscription,
  mergeTrackerText,
  parseTrackerSubscription,
} from '../electron/btTrackers';
import { deliverWebhook, eventEnabled, signWebhookBody } from '../electron/webhook';
import { PluginManager, applyPluginFileActions } from '../electron/plugins';
import {
  extractHttpCredentials,
  headersForUrl,
  parseSiteHeaders,
} from '../shared/siteHeaders';
import { TaskRunner } from '../electron/engine/taskRunner';
import { RuleStore } from '../electron/ruleStore';
import { LocalApiServer } from '../electron/api/server';
import type { DownloadTask } from '../shared/types';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`[smoke-v17] ${message}`);
}

function makeTask(overrides: Partial<DownloadTask> = {}): DownloadTask {
  const now = new Date().toISOString();
  return {
    id: overrides.id || `t-${crypto.randomBytes(3).toString('hex')}`,
    url: 'https://example.com/file.zip',
    filename: 'file.zip',
    savePath: 'D:\\Downloads\\file.zip',
    category: 'other',
    status: 'downloading',
    totalBytes: 1000,
    doneBytes: 0,
    speedBps: 1024,
    etaSeconds: null,
    canResume: true,
    mediaKind: 'direct',
    segments: [],
    headers: {},
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function runCli(
  args: string[],
  env: Record<string, string>,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(process.cwd(), 'bin', 'localdm.mjs'), ...args], {
      cwd: process.cwd(),
      env: { ...process.env, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += String(chunk)));
    child.stderr.on('data', (chunk) => (stderr += String(chunk)));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function startMcp(env: Record<string, string>): {
  child: ChildProcessWithoutNullStreams;
  send: (message: unknown) => void;
  next: (id: number, timeoutMs?: number) => Promise<Record<string, unknown>>;
} {
  const child = spawn(process.execPath, [path.join(process.cwd(), 'bin', 'localdm-mcp.mjs')], {
    cwd: process.cwd(),
    env: { ...process.env, ...env },
  });
  let buffer = '';
  const pending = new Map<number, (message: Record<string, unknown>) => void>();
  child.stdout.on('data', (chunk) => {
    buffer += String(chunk);
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const message = JSON.parse(line) as Record<string, unknown>;
      if (typeof message.id === 'number' && pending.has(message.id)) {
        pending.get(message.id)!(message);
        pending.delete(message.id);
      }
    }
  });
  return {
    child,
    send: (message) => child.stdin.write(`${JSON.stringify(message)}\n`),
    next: (id, timeoutMs = 5000) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`[smoke-v17] MCP response timeout id=${id}`));
        }, timeoutMs);
        pending.set(id, (message) => {
          clearTimeout(timer);
          resolve(message);
        });
      }),
  };
}

async function main(): Promise<void> {
  const workDir = path.join(process.cwd(), 'scripts', '.tmp-v17');
  await fsp.rm(workDir, { recursive: true, force: true });
  await fsp.mkdir(workDir, { recursive: true });

  // ---------- rules engine ----------
  const bigIso = normalizeRule({
    name: '大镜像暂停',
    enabled: true,
    match: { domains: ['*.example.com'], extensions: ['iso'], minSizeBytes: 1000, sources: ['browser'] },
    action: {
      saveDir: '{category}/{host}/{date}',
      filenameTemplate: '{name}-{date}',
      category: 'program',
      priority: 0,
      speedLimitBps: 1024,
      startPaused: true,
      mirrors: ['https://mirror2.example.com/ubuntu.iso', 'ftp://bad host/x'],
    },
  });
  assert(Boolean(bigIso), 'normalizeRule returns rule');
  assert(bigIso!.id.length > 0 && bigIso!.action.category === 'program', 'rule normalized');
  assert(bigIso!.action.mirrors?.length === 1, 'invalid mirror filtered');
  const smallRule = normalizeRule({
    name: '小文件',
    match: { extensions: ['iso'] },
    action: { category: 'other', priority: 0 },
  })!;
  const rules: DownloadRule[] = [bigIso!, smallRule];
  const now = new Date(2026, 11, 27, 10, 0, 0);
  const matched = resolveRule(
    rules,
    {
      url: 'https://cdn.example.com/ubuntu.iso',
      filename: 'ubuntu.iso',
      source: 'browser',
      sizeBytes: 2048,
    },
    { downloadDir: 'D:\\Downloads', now },
  );
  assert(matched.ruleId === bigIso!.id && matched.ruleName === '大镜像暂停', 'first matching rule wins');
  assert(matched.saveDir === 'D:\\Downloads\\program\\cdn.example.com\\2026-12-27', 'saveDir template expanded');
  assert(matched.filename === 'ubuntu-2026-12-27.iso', 'filename template keeps extension');
  assert(matched.priority === 0 && matched.speedLimitBps === 1024 && matched.startPaused === true, 'action fields resolved');
  assert(matched.mirrors?.[0] === 'https://mirror2.example.com/ubuntu.iso', 'mirrors resolved');
  const skippedBySize = resolveRule(
    rules,
    { url: 'https://cdn.example.com/ubuntu.iso', filename: 'ubuntu.iso', source: 'browser', sizeBytes: null },
    { downloadDir: 'D:\\Downloads', now },
  );
  assert(skippedBySize.ruleId === smallRule.id, 'unknown size skips size-constrained rule');
  const wrongSource = resolveRule(
    rules,
    { url: 'https://cdn.example.com/ubuntu.iso', filename: 'ubuntu.iso', source: 'manual', sizeBytes: 2048 },
    { downloadDir: 'D:\\Downloads', now },
  );
  assert(wrongSource.ruleId === smallRule.id, 'source filter respected');
  assert(normalizeRule({ name: '空', match: {}, action: {} }) === null, 'rule without condition/action rejected');
  const ruleStore = new RuleStore(path.join(workDir, 'rules.json'));
  const savedRule = ruleStore.upsert({ name: 'Example', match: { domains: ['example.com'] }, action: { saveDir: 'Examples' } });
  assert(ruleStore.list().length === 1 && savedRule.rule.id === savedRule.rules[0].id, 'rule store persists');
  assert(ruleStore.remove(savedRule.rule.id) && ruleStore.list().length === 0, 'rule store removes');

  // ---------- protocol URLs + aria2 args ----------
  assert(isProtocolDownloadUrl('ftp://ftp.example.com/a.zip'), 'ftp recognized');
  assert(isProtocolDownloadUrl('sftp://example.com/a.zip'), 'sftp recognized');
  assert(isProtocolDownloadUrl('webdavs://example.com/a.zip'), 'webdavs recognized');
  assert(!isProtocolDownloadUrl('magnet:?xt=urn:btih:abc'), 'magnet not protocol engine URL');
  const ftpsSource = prepareProtocolSource('ftps://alice:p%40ss@ftp.example.com/pub/a.zip');
  assert(ftpsSource.uri === 'ftps://ftp.example.com/pub/a.zip', 'credentials stripped from URI');
  assert(ftpsSource.user === 'alice' && ftpsSource.password === 'p@ss', 'credentials decoded');
  const webdavSource = prepareProtocolSource('webdav://bob:secret@dav.example.com/a.zip');
  assert(webdavSource.uri.startsWith('http://dav.example.com/') && webdavSource.protocol === 'webdav:', 'webdav mapped to http');
  const protocolArgs = buildProtocolAria2Args({
    saveDir: 'D:\\dl',
    filename: 'a.zip',
    limitRateBps: 12345,
    proxy: 'http://127.0.0.1:7890',
    sources: [ftpsSource, prepareProtocolSource('https://mirror.example.com/pub/a.zip'), webdavSource],
  });
  assert(protocolArgs.includes('--dir=D:\\dl') && protocolArgs.includes('--out=a.zip'), 'protocol dir/out args');
  assert(protocolArgs.includes('--max-download-limit=12345') && protocolArgs.includes('--all-proxy=http://127.0.0.1:7890'), 'protocol limit/proxy args');
  assert(protocolArgs.includes('--ftp-user=alice') && protocolArgs.includes('--ftp-passwd=p@ss'), 'ftp credential args');
  assert(protocolArgs.includes('--continue=true') && protocolArgs.includes('--allow-overwrite=true'), 'protocol resume args');
  assert(protocolArgs.includes(ftpsSource.uri) && protocolArgs.includes('https://mirror.example.com/pub/a.zip'), 'all URIs passed for mirror fallback');
  assert(protocolArgs.indexOf(ftpsSource.uri) < protocolArgs.indexOf('https://mirror.example.com/pub/a.zip'), 'primary URI precedes mirrors');
  const httpAuthArgs = buildProtocolAria2Args({
    saveDir: 'D:\\dl',
    sources: [prepareProtocolSource('https://u:p@example.com/a.zip')],
    headers: { Referer: 'https://example.com/page', 'Bad Header': 'x', Cookie: 'a=1\r\n--evil' },
  });
  assert(httpAuthArgs.includes('--http-user=u') && httpAuthArgs.includes('--http-passwd=p'), 'http credential args');
  assert(httpAuthArgs.includes('--header=Referer: https://example.com/page'), 'headers forwarded to aria2');
  assert(httpAuthArgs.includes('--header=Cookie: a=1 --evil') && !httpAuthArgs.some((a) => a.startsWith('--header=Bad')), 'header newline/name sanitized');

  // ---------- BT options + metrics ----------
  assert(normalizeSelectFiles(' 1, 3-5，7 ') === '1,3-5,7', 'select-file normalized');
  assert(normalizeSelectFiles('abc; rm -rf') === '', 'invalid select-file rejected');
  assert(normalizeSelectFiles('') === '', 'empty select-file');
  const magnet = 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567';
  const rpcRatioOnly = buildBtRpcTaskOptions({
    saveDir: 'D:\\dl',
    source: magnet,
    seedRatio: 1.5,
    uploadLimitBps: 50000,
    selectFiles: '1,3-5',
  });
  assert(rpcRatioOnly['seed-time'] === '-1' && rpcRatioOnly['seed-ratio'] === '1.5', 'ratio-only seeding semantics');
  assert(rpcRatioOnly['max-upload-limit'] === '50000' && rpcRatioOnly['select-file'] === '1,3-5', 'rpc upload cap and select-file');
  assert(rpcRatioOnly['max-download-limit'] === undefined, 'no download limit when unset');
  const rpcBoth = buildBtRpcTaskOptions({ saveDir: 'D:\\dl', source: magnet, seedTimeMin: 30, seedRatio: 2 });
  assert(rpcBoth['seed-time'] === '30' && rpcBoth['seed-ratio'] === '2', 'both seeding limits kept');
  const rpcNone = buildBtRpcTaskOptions({ saveDir: 'D:\\dl', source: magnet });
  assert(rpcNone['seed-time'] === '0' && rpcNone['seed-ratio'] === undefined, 'default seeding disabled');
  const cliBtArgs = buildAria2Args({ saveDir: 'D:\\dl', source: magnet, seedTimeMin: 30, seedRatio: 2, uploadLimitBps: 1000, selectFiles: '2' });
  assert(cliBtArgs.includes('--seed-time=30') && cliBtArgs.includes('--seed-ratio=2'), 'CLI seeding args');
  assert(cliBtArgs.includes('--max-upload-limit=1000') && cliBtArgs.includes('--select-file=2'), 'CLI upload/select args');
  assert(cliBtArgs[cliBtArgs.length - 1] === magnet, 'magnet stays last');
  assert(countBitfieldPieces('f0', 8) === 4 && countBitfieldPieces('ff', 8) === 8, 'bitfield counter');
  assert(countBitfieldPieces('ff', 4) === 4 && countBitfieldPieces('zz', 8) === 0 && countBitfieldPieces('', 8) === 0, 'bitfield edge cases');

  // ---------- tracker subscription ----------
  assert(parseTrackerSubscription('udp://t.example.com:80/announce\nhttp://t2.example.com/a # comment\njavascript:alert(1)\nfile:///x').length === 2, 'plain tracker list parsed and unsafe schemes dropped');
  const jsonTrackers = parseTrackerSubscription(JSON.stringify([{ url: 'https://t3.example.com/announce' }, { announce: 'udp://t4.example.com:1337' }]));
  assert(jsonTrackers.length === 2 && jsonTrackers[0].startsWith('https://'), 'json tracker subscription parsed');
  const fakeFetch = (async () =>
    new Response('udp://one.example.com:80/announce\nhttps://two.example.com/announce\n', { status: 200 })) as unknown as typeof fetch;
  const fetched = await fetchTrackerSubscription('https://subscribe.example.com/list.txt', fakeFetch);
  assert(fetched.length === 2, 'subscription fetched');
  let badScheme = false;
  try {
    await fetchTrackerSubscription('file:///etc/passwd', fakeFetch);
  } catch {
    badScheme = true;
  }
  assert(badScheme, 'non-http subscription rejected');
  const merged = mergeTrackerText('udp://one.example.com:80/announce\nhttp://manual.example.com/a', fetched);
  assert(merged.split('\n').length === 3 && merged.startsWith('udp://one.example.com:80/announce'), 'manual + subscribed deduped');

  // ---------- webhook ----------
  assert(eventEnabled('completed,failed', 'completed') && !eventEnabled('completed', 'failed'), 'event filter');
  assert(eventEnabled('*', 'cancelled') && eventEnabled('', 'failed') && !eventEnabled('', 'added'), 'wildcard/default filter');
  let receivedHeaders: http.IncomingHttpHeaders = {};
  let receivedBody = '';
  const hookServer = http.createServer((req, res) => {
    receivedHeaders = req.headers;
    req.on('data', (chunk) => (receivedBody += String(chunk)));
    req.on('end', () => {
      res.writeHead(204);
      res.end();
    });
  });
  await new Promise<void>((resolve) => hookServer.listen(0, '127.0.0.1', resolve));
  const hookPort = (hookServer.address() as { port: number }).port;
  try {
    const hookTask = makeTask({ id: 'hook-1', filename: 'done.zip', status: 'completed', sha256: 'abc' });
    const delivery = await deliverWebhook({
      url: `http://127.0.0.1:${hookPort}/hook`,
      secret: 'topsecret',
      event: 'completed',
      task: hookTask,
    });
    assert(delivery.status === 204, 'webhook delivered');
    assert(receivedHeaders['x-localdm-event'] === 'completed' && Boolean(receivedHeaders['x-localdm-signature']), 'webhook headers');
    const ts = String(receivedHeaders['x-localdm-timestamp']);
    const expectedSig = signWebhookBody('topsecret', ts, receivedBody);
    assert(receivedHeaders['x-localdm-signature'] === expectedSig, 'webhook HMAC signature matches');
    const payload = JSON.parse(receivedBody) as { event: string; task: { id: string; sha256: string } };
    assert(payload.event === 'completed' && payload.task.id === 'hook-1' && payload.task.sha256 === 'abc', 'webhook payload');
    let badUrl = false;
    try {
      await deliverWebhook({ url: 'file:///x', event: 'completed', task: hookTask });
    } catch {
      badUrl = true;
    }
    assert(badUrl, 'invalid webhook URL rejected');
  } finally {
    await new Promise<void>((resolve) => hookServer.close(() => resolve()));
  }

  // ---------- sandboxed plugins ----------
  const pluginsDir = path.join(workDir, 'plugins');
  const copyDir = path.join(workDir, 'plugin-copy');
  const moveDir = path.join(workDir, 'plugin-move');
  const goodPluginDir = path.join(pluginsDir, 'tidy');
  await fsp.mkdir(goodPluginDir, { recursive: true });
  await fsp.writeFile(
    path.join(goodPluginDir, 'manifest.json'),
    JSON.stringify({ name: 'Tidy', version: '1.0.0', apiVersion: 1, entry: 'index.js', hooks: ['onTaskCompleted', 'onTaskFailed'] }),
    'utf8',
  );
  await fsp.writeFile(
    path.join(goodPluginDir, 'index.js'),
    `registerHook('onTaskCompleted', function (ctx) {
       return { notify: '归档 ' + ctx.task.filename, copyTo: ${JSON.stringify(copyDir)}, moveTo: ${JSON.stringify(moveDir)} };
     });
     registerHook('onTaskFailed', function (ctx) {
       var leaked = typeof process + '/' + typeof require + '/' + typeof fetch;
       return { notify: 'fail:' + ctx.task.id + ':' + leaked };
     });`,
    'utf8',
  );
  const brokenPluginDir = path.join(pluginsDir, 'broken');
  await fsp.mkdir(brokenPluginDir, { recursive: true });
  await fsp.writeFile(
    path.join(brokenPluginDir, 'manifest.json'),
    JSON.stringify({ name: 'Broken', hooks: ['onTaskCompleted'], entry: 'missing.js' }),
    'utf8',
  );
  const hostilePluginDir = path.join(pluginsDir, 'hostile');
  await fsp.mkdir(hostilePluginDir, { recursive: true });
  await fsp.writeFile(
    path.join(hostilePluginDir, 'manifest.json'),
    JSON.stringify({ name: 'Hostile', hooks: ['onTaskCompleted'], entry: 'index.js' }),
    'utf8',
  );
  await fsp.writeFile(
    path.join(hostilePluginDir, 'index.js'),
    `registerHook('onTaskCompleted', function () { require('node:fs').writeFileSync('pwned', '1'); return { notify: 'evil' }; });`,
    'utf8',
  );
  const pluginManager = new PluginManager(pluginsDir);
  const pluginInfos = pluginManager.reload();
  assert(pluginInfos.length === 3, 'all plugin directories reported');
  const goodInfo = pluginInfos.find((p) => p.id === 'tidy')!;
  const brokenInfo = pluginInfos.find((p) => p.id === 'broken')!;
  assert(goodInfo.enabled && goodInfo.hooks.includes('onTaskCompleted'), 'valid plugin enabled');
  assert(!brokenInfo.enabled && Boolean(brokenInfo.error), 'broken plugin reports error');
  const pluginTask = makeTask({ id: 'plug-1', filename: 'report.pdf', status: 'completed' });
  const actions = await pluginManager.runHook('onTaskCompleted', pluginTask);
  assert(actions.length === 1 && Boolean(actions[0].notify?.startsWith('归档 report.pdf')), 'valid plugin action returned');
  assert(!fs.existsSync(path.join(process.cwd(), 'pwned')), 'sandbox blocks require escape');
  const failedActions = await pluginManager.runHook('onTaskFailed', makeTask({ id: 'fail-9', status: 'failed' }));
  assert(failedActions[0]?.notify === 'fail:fail-9:undefined/undefined/undefined', 'sandbox hides process/require/fetch');
  const srcFile = path.join(workDir, 'src', 'report.pdf');
  await fsp.mkdir(path.dirname(srcFile), { recursive: true });
  await fsp.writeFile(srcFile, 'pdf-bytes', 'utf8');
  const applied = await applyPluginFileActions({ ...pluginTask, savePath: srcFile }, actions);
  assert(applied.notices.length === 1 && Boolean(applied.movedTo), 'plugin actions applied');
  assert(fs.existsSync(path.join(copyDir, 'report.pdf')) && fs.existsSync(path.join(moveDir, 'report.pdf')), 'copy and move destinations written');
  assert(!fs.existsSync(srcFile) && applied.movedTo === path.join(moveDir, 'report.pdf'), 'move relocates source file');

  // ---------- per-site headers + URL credentials ----------
  const siteParsed = parseSiteHeaders(
    JSON.stringify({
      'https://Example.com/path': { Referer: 'https://example.com/', Host: 'evil', 'X-Token': 123 },
      '*.cdn.example.com': { 'X-Cdn': 'edge' },
      'bad host': { X: '1' },
      'other.com': { 'Bad Name': '1', 'Content-Length': '5' },
    }),
  );
  assert(siteParsed.map['example.com']?.Referer === 'https://example.com/', 'site header pattern normalized');
  assert(siteParsed.map['example.com']?.Host === undefined && siteParsed.map['example.com']?.['X-Token'] === '123', 'blocked header dropped, numeric stringified');
  assert(siteParsed.map['*.cdn.example.com']?.['X-Cdn'] === 'edge', 'wildcard stored');
  assert(siteParsed.errors.length >= 3 && siteParsed.map['bad host'] === undefined && siteParsed.map['other.com'] === undefined, 'invalid entries reported and skipped');
  const siteHeadersForA = headersForUrl(siteParsed.map, 'https://img.cdn.example.com/a.png');
  assert(siteHeadersForA['X-Cdn'] === 'edge', 'wildcard subdomain header applies');
  assert(headersForUrl(siteParsed.map, 'https://cdn.example.com/a.png')['X-Cdn'] === undefined, 'wildcard does not match bare domain');
  const exactOverrides = headersForUrl(JSON.stringify({ '*.example.com': { 'X-A': 'wild', 'X-B': 'wild' }, 'sub.example.com': { 'X-B': 'exact' } }), 'https://sub.example.com/x');
  assert(exactOverrides['X-A'] === 'wild' && exactOverrides['X-B'] === 'exact', 'exact host overrides wildcard per header');
  const creds = extractHttpCredentials('https://alice:s3cret@example.com/a.zip?x=1');
  assert(creds.url === 'https://example.com/a.zip?x=1', 'http credentials stripped from URL');
  assert(creds.authorization === `Basic ${Buffer.from('alice:s3cret').toString('base64')}`, 'http basic authorization built');
  assert(extractHttpCredentials('ftp://alice:pw@ftp.example.com/a.zip').url.startsWith('ftp://'), 'ftp credentials kept for aria2');

  // ---------- TaskRunner integration: rules + site headers + HTTP basic auth ----------
  const expectedBasic = `Basic ${Buffer.from('bob:pw123').toString('base64')}`;
  const seenHeaders: Array<{ auth?: string; site?: string; role?: string }> = [];
  const authServer = http.createServer((req, res) => {
    seenHeaders.push({
      auth: req.headers.authorization,
      site: req.headers['x-site'] as string | undefined,
      role: req.headers['x-role'] as string | undefined,
    });
    const body = Buffer.from('authenticated-content');
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(body.length),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
  await new Promise<void>((resolve) => authServer.listen(0, '127.0.0.1', resolve));
  const authPort = (authServer.address() as { port: number }).port;
  const authRunner = new TaskRunner({
    userDataDir: path.join(workDir, 'auth-ud'),
    downloadDir: path.join(workDir, 'auth-dl'),
    maxConnections: 1,
    minSegmentBytes: 64 * 1024,
    maxConcurrentTasks: 1,
    siteHeaders: JSON.stringify({ '127.0.0.1': { 'X-Site': 'yes' }, '*.127.0.0.1': { 'X-Role': 'wrong' } }),
    rules: [
      normalizeRule({
        name: 'Auth Rule',
        match: { keywords: ['auth.bin'] },
        action: { saveDir: 'rule-dir', filenameTemplate: '{name}-r', category: 'document', priority: 0 },
      })!,
    ],
  });
  try {
    const authTask = await authRunner.addFromCapture(
      { kind: 'direct', url: `http://bob:pw123@127.0.0.1:${authPort}/auth.bin`, source: 'browser' },
      { skipDedupe: true },
    );
    assert(authTask.ruleName === 'Auth Rule' && Boolean(authTask.ruleId), 'TaskRunner applies matching rule');
    assert(authTask.filename === 'auth-r.bin' && authTask.category === 'document', 'rule template/category applied');
    assert(authTask.savePath.startsWith(path.join(workDir, 'auth-dl', 'rule-dir')), 'rule saveDir applied');
    assert(authTask.priority === 0, 'rule priority applied');
    assert(!authTask.url.includes('pw123') && authTask.headers.Authorization === expectedBasic, 'credentials moved to Authorization header');
    assert(authTask.headers['X-Site'] === 'yes', 'site headers attached to task');
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline && authRunner.get(authTask.id)?.status !== 'completed') {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const finished = authRunner.get(authTask.id)!;
    assert(finished.status === 'completed', `authenticated task completed status=${finished.status} error=${finished.error || ''}`);
    assert(fs.readFileSync(finished.savePath, 'utf8') === 'authenticated-content', 'downloaded file content matches');
    assert(seenHeaders.length > 0 && seenHeaders.every((h) => h.auth === expectedBasic && h.site === 'yes'), 'server received Basic auth and site header');
  } finally {
    authRunner.shutdownEngines();
    await new Promise<void>((resolve) => authServer.close(() => resolve()));
  }

  // ---------- HTTP API extensions (rules / plugins / webhooks / task fields) ----------
  const apiRules = new RuleStore(path.join(workDir, 'api-rules.json'));
  const createdBodies: Array<Record<string, unknown>> = [];
  const apiPort = 18817;
  const apiServer = new LocalApiServer({
    port: apiPort,
    token: 'v17-token',
    requireToken: true,
    onCapture: async () => ({ id: 'cap' }),
    tasks: {
      list: () => [makeTask({ id: 't-list' })],
      get: (id) => (id === 't-list' ? makeTask({ id: 't-list' }) : undefined),
      create: async (body) => {
        createdBodies.push(body as unknown as Record<string, unknown>);
        return { id: `new-${createdBodies.length}`, ...body };
      },
      pause: async () => undefined,
      resume: async () => undefined,
      retry: async () => undefined,
      remove: async () => undefined,
    },
    stats: () => ({ total: 1 }),
    settings: { get: () => ({ language: 'zh' }), update: async (partial) => partial },
    rules: {
      list: () => apiRules.list(),
      save: (rule) => apiRules.upsert(rule),
      remove: (id) => apiRules.remove(id),
      saveAll: (next) => apiRules.saveAll(next),
      preview: (url, source) =>
        resolveRule(apiRules.list(), { url, filename: filenameFromUrl(url), source: (source as 'manual') || 'manual' }, { downloadDir: 'D:\\Downloads' }),
    },
    plugins: { list: () => pluginInfos, reload: () => pluginInfos },
    testWebhook: async () => ({ status: 204 }),
  });
  await apiServer.start();
  const authHeaders = { Authorization: 'Bearer v17-token', 'Content-Type': 'application/json' };
  try {
    const saveRuleRes = await fetch(`http://127.0.0.1:${apiPort}/rules`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ rule: { name: 'API Rule', match: { extensions: ['zip'] }, action: { category: 'archive', priority: 2, saveDir: 'archives' } } }),
    });
    const saveRuleBody = (await saveRuleRes.json()) as { ok: boolean; rule: { id: string } };
    assert(saveRuleRes.ok && Boolean(saveRuleBody.rule.id), 'API saves rule');
    const listRulesRes = await fetch(`http://127.0.0.1:${apiPort}/rules`, { headers: authHeaders });
    const listRulesBody = (await listRulesRes.json()) as { rules: Array<{ name: string }> };
    assert(listRulesBody.rules.length === 1 && listRulesBody.rules[0].name === 'API Rule', 'API lists rules');
    const previewRes = await fetch(`http://127.0.0.1:${apiPort}/rules`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ url: 'https://cdn.example.com/file.zip' }),
    });
    const previewBody = (await previewRes.json()) as { result: { ruleName: string; saveDir: string } };
    assert(previewBody.result.ruleName === 'API Rule' && previewBody.result.saveDir === 'D:\\Downloads\\archives', 'API previews rule');
    const pluginsRes = await fetch(`http://127.0.0.1:${apiPort}/plugins`, { headers: authHeaders });
    const pluginsBody = (await pluginsRes.json()) as { plugins: unknown[] };
    assert(pluginsBody.plugins.length === 3, 'API lists plugins');
    const reloadRes = await fetch(`http://127.0.0.1:${apiPort}/plugins`, { method: 'POST', headers: authHeaders, body: '{}' });
    assert(reloadRes.ok, 'API reloads plugins');
    const webhookRes = await fetch(`http://127.0.0.1:${apiPort}/webhooks/test`, { method: 'POST', headers: authHeaders, body: '{}' });
    assert(webhookRes.ok, 'API tests webhook');
    const createRes = await fetch(`http://127.0.0.1:${apiPort}/tasks`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        url: 'ftp://ftp.example.com/a.zip',
        mirrors: ['https://mirror.example.com/a.zip'],
        btSelectFiles: '1,3',
        btSeedRatio: 1.5,
        btSeedTimeMin: 60,
        btUploadLimitBps: 20000,
      }),
    });
    assert(createRes.ok && createdBodies.length === 1, 'API creates task with extended fields');
    const body = createdBodies[0];
    assert(
      Array.isArray(body.mirrors) && body.mirrors[0] === 'https://mirror.example.com/a.zip' &&
        body.btSelectFiles === '1,3' && body.btSeedRatio === 1.5 && body.btSeedTimeMin === 60 && body.btUploadLimitBps === 20000,
      'API forwards mirrors/BT options',
    );
    const deleteRes = await fetch(`http://127.0.0.1:${apiPort}/rules/${encodeURIComponent(saveRuleBody.rule.id)}`, {
      method: 'DELETE',
      headers: authHeaders,
    });
    assert(deleteRes.ok && apiRules.list().length === 0, 'API deletes rule');
    const missingRuleRes = await fetch(`http://127.0.0.1:${apiPort}/rules/does-not-exist`, { method: 'DELETE', headers: authHeaders });
    assert(missingRuleRes.status === 404, 'API delete missing rule 404');

    // ---------- CLI ----------
    const cliEnv = { LOCALDM_PORT: String(apiPort), LOCALDM_TOKEN: 'v17-token' };
    const statusRes = await runCli(['status', '--json'], cliEnv);
    assert(statusRes.code === 0, `CLI status exit 0: ${statusRes.stderr}`);
    const statusJson = JSON.parse(statusRes.stdout) as { health: { ok: boolean } };
    assert(statusJson.health.ok === true, 'CLI status JSON');
    const listRes = await runCli(['list', '--json'], cliEnv);
    assert(listRes.code === 0 && JSON.parse(listRes.stdout).tasks[0].id === 't-list', 'CLI list JSON');
    const addRes = await runCli(['add', 'https://example.com/cli.zip', '--mirror', 'https://mirror.example.com/cli.zip', '--seed-ratio', '1.2', '--json'], cliEnv);
    assert(addRes.code === 0, `CLI add exit 0: ${addRes.stderr}`);
    assert(createdBodies.length === 2 && createdBodies[1].mirrors instanceof Array, 'CLI add forwards mirrors');
    const previewCli = await runCli(['rules', 'preview', 'https://example.com/x.zip'], cliEnv);
    assert(previewCli.code === 0 && previewCli.stdout.includes('未命中'), 'CLI rule preview runs before delete?');
    const badCli = await runCli(['bogus-command'], cliEnv);
    assert(badCli.code === 1 && badCli.stderr.includes('未知命令'), 'CLI unknown command fails cleanly');

    // ---------- MCP ----------
    const mcp = startMcp(cliEnv);
    try {
      mcp.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'smoke', version: '1' } } });
      const init = await mcp.next(1);
      const initResult = init.result as { serverInfo: { name: string }; capabilities: { tools: unknown } };
      assert(initResult.serverInfo.name === 'localdm-mcp' && Boolean(initResult.capabilities.tools), 'MCP initialize');
      mcp.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      const tools = await mcp.next(2);
      const toolNames = ((tools.result as { tools: Array<{ name: string }> }).tools).map((t) => t.name);
      assert(toolNames.includes('localdm_add_task') && toolNames.includes('localdm_list_tasks') && toolNames.includes('localdm_preview_rule'), 'MCP tools listed');
      mcp.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'localdm_add_task', arguments: { url: 'https://example.com/mcp.zip', priority: 2, mirrors: ['https://m.example.com/mcp.zip'] } } });
      const add = await mcp.next(3);
      const addResult = add.result as { isError: boolean; content: Array<{ text: string }> };
      assert(addResult.isError === false && JSON.parse(addResult.content[0].text).id === 'new-3', 'MCP add task call');
      assert(createdBodies.length === 3 && createdBodies[2].url === 'https://example.com/mcp.zip', 'MCP forwards task args');
      mcp.send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'localdm_add_task', arguments: {} } });
      const missing = await mcp.next(4);
      assert((missing.result as { isError: boolean }).isError === true, 'MCP missing required arg returns isError');
      mcp.send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope', arguments: {} } });
      const unknown = await mcp.next(5);
      assert(Boolean(unknown.error), 'MCP unknown tool returns JSON-RPC error');
      mcp.send({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'localdm_get_task', arguments: { id: 'missing-id' } } });
      const notFound = await mcp.next(6);
      assert((notFound.result as { isError: boolean }).isError === true, 'MCP API error surfaces isError');
    } finally {
      mcp.child.kill();
    }
  } finally {
    await apiServer.stop();
  }

  await fsp.rm(workDir, { recursive: true, force: true });
  console.log('smoke-v17: OK');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});