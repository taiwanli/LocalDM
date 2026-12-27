import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { normalizeRule, resolveRule, validateRuleRegexPatterns, type DownloadRule } from '../shared/rules';
import { filenameFromUrl } from '../shared/url';
import { RuleHitStore, RuleStore } from '../electron/ruleStore';
import {
  buildSourceCandidates,
  isSourceFailoverError,
  RangeEngine,
  sidecarPathFor,
  type SourceSwitchInfo,
} from '../electron/engine/rangeEngine';
import {
  canTranscode,
  extractZip,
  runPostProcessing,
  transcodeArgsFor,
} from '../electron/engine/postProcess';
import { TaskRunner, shouldUseProtocolEngine } from '../electron/engine/taskRunner';
import { WebhookOutbox } from '../electron/webhookOutbox';
import { signWebhookBody } from '../electron/webhook';
import { PluginManager, applyPluginFileActions } from '../electron/plugins';
import { LocalApiServer } from '../electron/api/server';
import type { DownloadTask } from '../shared/types';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`[smoke-v20] ${message}`);
}

function makeTask(overrides: Partial<DownloadTask> = {}): DownloadTask {
  const now = new Date().toISOString();
  return {
    id: overrides.id || `t-${crypto.randomBytes(3).toString('hex')}`,
    url: 'https://example.com/file.zip',
    filename: 'file.zip',
    savePath: path.join(process.cwd(), 'scripts', '.tmp-v20', 'file.zip'),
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

// ---------- minimal stored-ZIP builder ----------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = (CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)) >>> 0;
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipSpecEntry {
  name: string;
  data?: Buffer;
  crc?: number;
  flags?: number;
  externalAttrs?: number;
  method?: number;
}

function buildZip(entries: ZipSpecEntry[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = entry.data ?? Buffer.alloc(0);
    const method = entry.method ?? 0;
    const payload = method === 0 ? data : zlib.deflateRawSync(data);
    const flags = entry.flags ?? 0;
    const crc = entry.crc ?? crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc >>> 0, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, payload);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x031e, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc >>> 0, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(entry.externalAttrs ?? 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + payload.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

function rangeServer(body: Buffer, etag: string): http.Server {
  return http.createServer((req, res) => {
    const baseHeaders: Record<string, string> = {
      'Content-Type': 'application/zip',
      'Accept-Ranges': 'bytes',
      ETag: etag,
      'Last-Modified': 'Sat, 26 Dec 2026 10:00:00 GMT',
    };
    const range = String(req.headers.range || '');
    const match = /bytes=(\d+)-(\d*)/.exec(range);
    if (!match) {
      res.writeHead(200, { ...baseHeaders, 'Content-Length': String(body.length) });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }
    const start = Number(match[1]);
    const end = match[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1;
    if (start > end || start >= body.length) {
      res.writeHead(416, { 'Content-Range': `bytes */${body.length}` });
      res.end();
      return;
    }
    const slice = body.subarray(start, end + 1);
    res.writeHead(206, {
      ...baseHeaders,
      'Content-Range': `bytes ${start}-${end}/${body.length}`,
      'Content-Length': String(slice.length),
    });
    res.end(req.method === 'HEAD' ? undefined : slice);
  });
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
  });
}
function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function runCli(args: string[], env: Record<string, string> = {}): Promise<{ code: number | null; stdout: string; stderr: string }> {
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
    let idx: number;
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
          reject(new Error(`[smoke-v20] MCP response timeout id=${id}`));
        }, timeoutMs);
        pending.set(id, (message) => {
          clearTimeout(timer);
          resolve(message);
        });
      }),
  };
}

async function main(): Promise<void> {
  const workDir = path.join(process.cwd(), 'scripts', '.tmp-v20');
  await fsp.rm(workDir, { recursive: true, force: true });
  await fsp.mkdir(workDir, { recursive: true });

  // ============ 1. rules regex / reorder / hit history ============
  const regexRule = normalizeRule({
    name: '版本压缩包',
    match: { regex: ['/releases/v\\d+\\.zip'] },
    action: { category: 'archive', mirrors: ['https://mirror.example.com/v2.zip'] },
  });
  assert(Boolean(regexRule) && regexRule!.match.regex?.length === 1, 'regex rule normalized');
  const regexRules: DownloadRule[] = [regexRule!];
  const regexHit = resolveRule(
    regexRules,
    { url: 'https://cdn.example.com/Releases/V12.zip', filename: 'V12.zip', source: 'manual' },
    { downloadDir: 'D:\\Downloads' },
  );
  assert(regexHit.ruleId === regexRule!.id, 'regex matches case-insensitively against URL/filename');
  assert(
    !resolveRule(
      regexRules,
      { url: 'https://cdn.example.com/releases/latest.zip', filename: 'latest.zip', source: 'manual' },
      { downloadDir: 'D:\\Downloads' },
    ).ruleId,
    'regex non-match falls through',
  );
  assert(validateRuleRegexPatterns(['ok', '(broken']).length === 1, 'invalid regex reported');
  assert(validateRuleRegexPatterns(Array.from({ length: 21 }, () => 'x')).length === 1, 'regex count limit 20');
  assert(
    normalizeRule({ name: 'bad', match: { regex: ['('] }, action: { category: 'other' } }) === null,
    'rule with only invalid regex rejected',
  );

  const ruleFile = path.join(workDir, 'rules.json');
  const ruleStore = new RuleStore(ruleFile);
  const r1 = ruleStore.upsert({ name: 'One', match: { domains: ['one.example'] }, action: { category: 'archive' } });
  const r2 = ruleStore.upsert({ name: 'Two', match: { domains: ['two.example'] }, action: { category: 'archive' } });
  const r3 = ruleStore.upsert({ name: 'Three', match: { domains: ['three.example'] }, action: { category: 'archive' } });
  const reordered = ruleStore.reorder([r3.rule.id, r1.rule.id]);
  assert(
    reordered.map((rule) => rule.name).join(',') === 'Three,One,Two',
    `rule reorder keeps omitted rules at the end: ${reordered.map((r) => r.name).join(',')}`,
  );
  assert(new RuleStore(ruleFile).list().map((rule) => rule.name).join(',') === 'Three,One,Two', 'rule order persisted');

  const hitStore = new RuleHitStore(path.join(workDir, 'rule-hits.json'), 200);
  for (let i = 0; i < 205; i += 1) {
    hitStore.record({ ruleId: 'r-1', ruleName: 'R', url: `https://example.com/${i}.zip`, filename: `${i}.zip`, source: 'manual' });
  }
  const hitList = new RuleHitStore(path.join(workDir, 'rule-hits.json'), 200).list();
  assert(hitList.length === 200 && hitList[0].filename === '204.zip', 'rule hit ring buffer max 200 newest first');

  // ============ 2. RangeEngine candidate/failover semantics ============
  assert(
    buildSourceCandidates({
      url: 'https://primary.example/a.zip',
      mirrorUrls: ['https://mirror.example/a.zip', 'ftp://ignored.example/a.zip'],
      activeSourceUrl: 'https://good.example/a.zip',
    }).join(',') ===
      'https://good.example/a.zip,https://primary.example/a.zip,https://mirror.example/a.zip',
    'source candidates order: last-known-good, primary, HTTP mirrors',
  );
  assert(isSourceFailoverError(new Error('HTTP 500')) && !isSourceFailoverError(new Error('ENOSPC')), 'failover error filter');
  assert(shouldUseProtocolEngine({ url: 'https://example.com/a.zip', mediaKind: 'direct', mirrorUrls: ['https://m.example.com/a.zip'] }) === false, 'HTTP mirrors use RangeEngine');
  assert(shouldUseProtocolEngine({ url: 'ftp://example.com/a.zip', mediaKind: 'direct', mirrorUrls: ['https://m.example.com/a.zip'] }) === true, 'FTP still uses ProtocolEngine');

  // ============ 3. ZIP extraction security ============
  const zipPath = path.join(workDir, 'sample.zip');
  const validZip = buildZip([
    { name: 'hello.txt', data: Buffer.from('hello localdm', 'utf8') },
    { name: 'sub/note.txt', data: Buffer.from('nested note', 'utf8') },
  ]);
  await fsp.writeFile(zipPath, validZip);
  const extracted = await extractZip(zipPath, { destRootDir: path.join(workDir, 'extract-out') });
  assert(extracted.files === 2 && extracted.bytes === Buffer.byteLength('hello localdm') + Buffer.byteLength('nested note'), 'valid zip extracted');
  assert(fs.readFileSync(path.join(extracted.destDir, 'hello.txt'), 'utf8') === 'hello localdm', 'extracted file content');
  assert(fs.readFileSync(path.join(extracted.destDir, 'sub', 'note.txt'), 'utf8') === 'nested note', 'nested file extracted');
  const extractedAgain = await extractZip(zipPath, { destRootDir: path.join(workDir, 'extract-out') });
  assert(extractedAgain.destDir !== extracted.destDir, 'second extraction uses unique directory');

  const slipZip = path.join(workDir, 'slip.zip');
  await fsp.writeFile(slipZip, buildZip([{ name: '../evil.txt', data: Buffer.from('evil') }]));
  let slipRejected = false;
  try {
    await extractZip(slipZip, { destRootDir: path.join(workDir, 'extract-slip') });
  } catch (error) {
    slipRejected = /目录穿越|越出/u.test(String(error));
  }
  assert(slipRejected && !fs.existsSync(path.join(workDir, 'evil.txt')), 'zip-slip rejected');

  const absZip = path.join(workDir, 'abs.zip');
  await fsp.writeFile(absZip, buildZip([{ name: 'C:/Windows/evil.txt', data: Buffer.from('evil') }]));
  let absRejected = false;
  try {
    await extractZip(absZip, { destRootDir: path.join(workDir, 'extract-abs') });
  } catch (error) {
    absRejected = /绝对路径|盘符/u.test(String(error));
  }
  assert(absRejected, 'absolute drive path rejected');

  const crcZip = path.join(workDir, 'crc.zip');
  await fsp.writeFile(crcZip, buildZip([{ name: 'bad.txt', data: Buffer.from('data'), crc: 0x12345678 }]));
  let crcRejected = false;
  try {
    await extractZip(crcZip, { destRootDir: path.join(workDir, 'extract-crc') });
  } catch (error) {
    crcRejected = /CRC/u.test(String(error));
  }
  assert(crcRejected, 'CRC mismatch rejected');

  let sizeRejected = false;
  try {
    await extractZip(zipPath, { destRootDir: path.join(workDir, 'extract-size'), maxTotalBytes: 5 });
  } catch (error) {
    sizeRejected = /大小|上限|超过/u.test(String(error));
  }
  assert(sizeRejected, 'total size limit enforced');

  let countRejected = false;
  try {
    await extractZip(zipPath, { destRootDir: path.join(workDir, 'extract-count'), maxFiles: 1 });
  } catch (error) {
    countRejected = /文件数|上限|超过/u.test(String(error));
  }
  assert(countRejected, 'file count limit enforced');

  const symlinkZip = path.join(workDir, 'symlink.zip');
  await fsp.writeFile(symlinkZip, buildZip([{ name: 'link.txt', data: Buffer.from('/etc/passwd'), externalAttrs: ((0o120777 << 16) >>> 0) }]));
  let symlinkRejected = false;
  try {
    await extractZip(symlinkZip, { destRootDir: path.join(workDir, 'extract-symlink') });
  } catch (error) {
    symlinkRejected = /符号链接|symlink/iu.test(String(error));
  }
  assert(symlinkRejected, 'symlink entry rejected');

  const encryptedZip = path.join(workDir, 'encrypted.zip');
  await fsp.writeFile(encryptedZip, buildZip([{ name: 'secret.txt', data: Buffer.from('x'), flags: 1 }]));
  let encryptedRejected = false;
  try {
    await extractZip(encryptedZip, { destRootDir: path.join(workDir, 'extract-encrypted') });
  } catch (error) {
    encryptedRejected = /加密|encrypted/iu.test(String(error));
  }
  assert(encryptedRejected, 'encrypted zip rejected');
  assert(canTranscode('movie.mkv', 'mp4') && canTranscode('song.flac', 'mp3') && !canTranscode('a.mp3', 'mp4'), 'transcode eligibility');
  assert(
    transcodeArgsFor('in.mkv', 'out.mp4', 'mp4').includes('libx264') &&
      transcodeArgsFor('in.mkv', 'out.mp3', 'mp3').includes('libmp3lame'),
    'transcode args',
  );
  const postResult = await runPostProcessing(zipPath, {
    extractArchive: true,
    extractDir: path.join(workDir, 'post-out'),
    transcodeEnabled: false,
    transcodeTarget: 'mp4',
    ffmpegPath: '',
  });
  assert(
    postResult.steps.length === 1 && postResult.steps[0].kind === 'extract' && postResult.steps[0].status === 'done' &&
      postResult.derivedFiles.length === 1 && fs.existsSync(path.join(postResult.derivedFiles[0], 'hello.txt')),
    'runPostProcessing extracts archive',
  );

  // ============ 4. TaskRunner mirror failover + post-process + rule hits ============
  const primaryServer = http.createServer((_req, res) => {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('missing');
  });
  const primaryPort = await listen(primaryServer);
  const mirrorServer = rangeServer(validZip, '"zip-etag-1"');
  const mirrorPort = await listen(mirrorServer);
  const primaryUrl = `http://127.0.0.1:${primaryPort}/bundle.zip`;
  const mirrorUrl = `http://127.0.0.1:${mirrorPort}/bundle.zip`;
  const ruleHits: Array<Record<string, unknown>> = [];
  const runner = new TaskRunner({
    userDataDir: path.join(workDir, 'runner-ud'),
    downloadDir: path.join(workDir, 'runner-dl'),
    maxConnections: 2,
    minSegmentBytes: 64 * 1024,
    maxConcurrentTasks: 1,
    postExtractArchive: true,
    postExtractDir: path.join(workDir, 'runner-extract'),
    rules: [
      normalizeRule({
        name: 'Zip Mirror',
        match: { regex: ['bundle\\.zip$'] },
        action: { mirrors: [mirrorUrl], category: 'archive' },
      })!,
    ],
    onRuleMatched: (hit) => ruleHits.push(hit as unknown as Record<string, unknown>),
  });
  try {
    const failoverTask = await runner.addFromCapture(
      { kind: 'direct', url: primaryUrl, suggestedFilename: 'bundle.zip', source: 'manual' },
      { skipDedupe: true },
    );
    assert(
      failoverTask.ruleName === 'Zip Mirror' && failoverTask.mirrorUrls?.[0] === mirrorUrl,
      `rule mirror attached to task: ruleName=${failoverTask.ruleName} mirrorUrls=${JSON.stringify(failoverTask.mirrorUrls)} expected=${mirrorUrl}`,
    );
    assert(ruleHits.length === 1 && ruleHits[0].ruleName === 'Zip Mirror' && ruleHits[0].filename === 'bundle.zip', 'onRuleMatched hit recorded');
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const cur = runner.get(failoverTask.id);
      if (cur && (cur.status === 'completed' || cur.status === 'failed' || cur.status === 'cancelled')) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const finished = runner.get(failoverTask.id)!;
    assert(finished.status === 'completed', `failover download completed status=${finished.status} error=${finished.error || ''}`);
    assert(finished.activeSourceUrl === mirrorUrl && finished.sourceSwitchCount === 1, 'active source switched to healthy mirror');
    assert(finished.sourceHistory?.length === 1 && finished.sourceHistory[0].from === primaryUrl && finished.sourceHistory[0].to === mirrorUrl, 'source history recorded');
    assert(fs.readFileSync(finished.savePath).equals(validZip), 'downloaded bytes match mirror content');
    const postDeadline = Date.now() + 5000;
    while (Date.now() < postDeadline && !runner.get(failoverTask.id)?.postProcessSteps?.length) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const withPost = runner.get(failoverTask.id)!;
    const extractStep = withPost.postProcessSteps?.find((step) => step.kind === 'extract');
    assert(extractStep?.status === 'done', `postProcess extract recorded: ${JSON.stringify(withPost.postProcessSteps)}`);
    assert(
      Boolean(withPost.derivedFiles?.length) && fs.existsSync(path.join(withPost.derivedFiles![0], 'hello.txt')),
      'postProcess extracted archive output exists',
    );
  } finally {
    runner.shutdownEngines();
    await close(primaryServer);
    await close(mirrorServer);
  }

  // ============ 5. RangeEngine stale sidecar across mirrors -> clean restart ============
  const deadServer = http.createServer((_req, res) => {
    res.writeHead(500);
    res.end('down');
  });
  const deadPort = await listen(deadServer);
  const freshBody = Buffer.from('FRESH-MIRROR-CONTENT-'.repeat(20), 'utf8');
  const freshServer = rangeServer(freshBody, '"fresh-etag"');
  const freshPort = await listen(freshServer);
  const freshUrl = `http://127.0.0.1:${freshPort}/fresh.bin`;
  const sidecarDir = path.join(workDir, 'sidecars');
  const staleTask = makeTask({
    id: 'stale-resume',
    url: `http://127.0.0.1:${deadPort}/fresh.bin`,
    filename: 'fresh.bin',
    savePath: path.join(workDir, 'stale-dl', 'fresh.bin'),
    totalBytes: 5,
    activeSourceUrl: freshUrl,
  });
  await fsp.mkdir(path.dirname(staleTask.savePath), { recursive: true });
  await fsp.writeFile(`${staleTask.savePath}.part`, 'STALE');
  await fsp.mkdir(sidecarDir, { recursive: true });
  await fsp.writeFile(
    sidecarPathFor(sidecarDir, staleTask.id),
    JSON.stringify({
      url: staleTask.url,
      etag: '"old-etag"',
      lastModified: null,
      totalLength: 5,
      segments: [{ start: 0, end: 5, done: 5 }],
      partPath: `${staleTask.savePath}.part`,
      updatedAt: new Date().toISOString(),
    }),
  );
  const engine = new RangeEngine({ maxConnections: 2, minSegmentBytes: 64 * 1024, sidecarDir });
  const statuses: string[] = [];
  const switches: SourceSwitchInfo[] = [];
  let resolvedStalePath = staleTask.savePath;
  try {
    await engine.resume(
      staleTask,
      {
        onProgress: () => undefined,
        onStatus: (_id, status, error) => statuses.push(error ? `${status}:${error}` : status),
        onSourceSwitch: (_id, info) => switches.push(info),
        onPathResolved: (_id, savePath) => {
          resolvedStalePath = savePath;
        },
      },
      { probeCooldownMs: 20, probeMaxRounds: 1 },
    );
  } finally {
    await close(deadServer);
    await close(freshServer);
  }
  assert(statuses.includes('completed'), `stale resume across mirror completed: ${statuses.join('|')}`);
  assert(resolvedStalePath !== staleTask.savePath, 'stale .part forced a unique fresh destination instead of appending');
  assert(fs.readFileSync(resolvedStalePath).equals(freshBody), 'incompatible sidecar was discarded and mirror bytes downloaded cleanly');
  assert(switches.length === 0, 'last-known-good source preferred directly without switch record');

  // ============ 6. Webhook outbox retry/backoff/replay/secret rotation ============
  let clock = 1000;
  let hookAttempts = 0;
  const hookHeaders: http.IncomingHttpHeaders[] = [];
  const hookBodies: string[] = [];
  const outboxFetch = (async (_url: unknown, init?: RequestInit) => {
    hookAttempts += 1;
    if (hookAttempts < 3) throw new Error(`connect ECONNREFUSED attempt ${hookAttempts}`);
    const headers = new Headers(init?.headers as HeadersInit | undefined);
    hookHeaders.push(Object.fromEntries(headers.entries()));
    hookBodies.push(String(init?.body || ''));
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  let currentSecret = 'secret-v1';
  const outboxFile = path.join(workDir, 'webhook-outbox.json');
  const outbox = new WebhookOutbox(outboxFile, {
    maxAttempts: 3,
    baseDelayMs: 100,
    maxDelayMs: 500,
    fetchImpl: outboxFetch,
    secretProvider: () => currentSecret,
    now: () => clock,
  });
  const hookTask = makeTask({ id: 'wh-task', filename: 'report.zip', status: 'completed' });
  const queuedRecord = outbox.enqueue('completed', hookTask, 'http://127.0.0.1:9/hook');
  hookTask.filename = 'mutated-after-enqueue.zip';
  let run1 = await outbox.processDue(clock);
  let rec = outbox.get(queuedRecord.id)!;
  assert(run1.processed === 1 && rec.status === 'retrying' && rec.attempts === 1 && rec.nextAttemptAt === clock + 100, 'first failure schedules exponential backoff');
  const early = await outbox.processDue(clock + 99);
  assert(early.processed === 0 && outbox.get(queuedRecord.id)!.attempts === 1, 'not due before backoff expires');
  clock += 100;
  await outbox.processDue(clock);
  rec = outbox.get(queuedRecord.id)!;
  assert(rec.status === 'retrying' && rec.attempts === 2 && rec.nextAttemptAt === clock + 200, 'second failure doubles backoff');
  currentSecret = 'secret-v2-rotated';
  clock += 200;
  const run3 = await outbox.processDue(clock);
  rec = outbox.get(queuedRecord.id)!;
  assert(run3.succeeded === 1 && rec.status === 'success' && rec.attempts === 3 && rec.lastStatusCode === 204, 'third attempt succeeds');
  assert(outbox.get(queuedRecord.id)!.task.filename === 'report.zip', 'outbox keeps task snapshot');
  assert(hookBodies.length === 1 && JSON.parse(hookBodies[0]).task.filename === 'report.zip', 'signed payload uses snapshotted task');
  const receivedHeaders = hookHeaders[0] || {};
  const expectedSig = signWebhookBody('secret-v2-rotated', String(receivedHeaders['x-localdm-signature'] ? receivedHeaders['x-localdm-timestamp'] : ''), hookBodies[0]);
  assert(receivedHeaders['x-localdm-signature'] === expectedSig, 'secret rotation applied on each delivery attempt');
  const reloadedOutbox = new WebhookOutbox(outboxFile, { maxAttempts: 3, fetchImpl: outboxFetch, secretProvider: () => currentSecret, now: () => clock });
  assert(reloadedOutbox.list().length === 1 && reloadedOutbox.list()[0].status === 'success', 'outbox persisted');
  const replayed = reloadedOutbox.replay(queuedRecord.id)!;
  assert(replayed.status === 'pending' && replayed.attempts === 0, 'replay resets delivery');
  clock += 1;
  await reloadedOutbox.processDue(clock);
  assert(reloadedOutbox.get(queuedRecord.id)!.status === 'success', 'replay delivers again');
  assert(reloadedOutbox.remove(queuedRecord.id) && reloadedOutbox.list().length === 0, 'outbox remove');
  assert(reloadedOutbox.remove(queuedRecord.id) === false, 'outbox remove missing returns false');

  // ============ 7. Plugin API v2 worker isolation, permissions, timeout, enable state ============
  const pluginsDir = path.join(workDir, 'plugins');
  const pluginCopy = path.join(workDir, 'plugin-v2-copy');
  const pluginMove = path.join(workDir, 'plugin-v2-move');
  const readerDir = path.join(pluginsDir, 'reader');
  await fsp.mkdir(readerDir, { recursive: true });
  await fsp.writeFile(
    path.join(readerDir, 'manifest.json'),
    JSON.stringify({ name: 'Reader', version: '2.0.0', apiVersion: 2, entry: 'index.js', hooks: ['onTaskCompleted'], permissions: ['task:read', 'notify', 'copyTo'] }),
  );
  await fsp.writeFile(
    path.join(readerDir, 'index.js'),
    `module.exports = { onTaskCompleted(ctx, host) {
       host.log('url=' + (ctx.task.url || ''));
       var denied = false;
       try { host.moveTo(${JSON.stringify(pluginMove)}); } catch (e) { denied = true; }
       var leaked = typeof require + '/' + typeof process + '/' + typeof fetch;
       return { notify: (denied ? 'denied-ok' : 'no-deny') + '/' + leaked, copyTo: ${JSON.stringify(pluginCopy)} };
     } };`,
  );
  const minimalDir = path.join(pluginsDir, 'minimal');
  await fsp.mkdir(minimalDir, { recursive: true });
  await fsp.writeFile(
    path.join(minimalDir, 'manifest.json'),
    JSON.stringify({ name: 'Minimal', version: '2.0.0', apiVersion: 2, entry: 'index.js', hooks: ['onTaskCompleted'], permissions: [] }),
  );
  await fsp.writeFile(
    path.join(minimalDir, 'index.js'),
    `module.exports = { onTaskCompleted(ctx) { if (ctx.task.url || ctx.task.savePath) throw new Error('leaked-task-details'); return {}; } };`,
  );
  const slowDir = path.join(pluginsDir, 'slow');
  await fsp.mkdir(slowDir, { recursive: true });
  await fsp.writeFile(
    path.join(slowDir, 'manifest.json'),
    JSON.stringify({ name: 'Slow', version: '2.0.0', apiVersion: 2, entry: 'index.js', hooks: ['onTaskCompleted'], permissions: ['notify'] }),
  );
  await fsp.writeFile(path.join(slowDir, 'index.js'), `module.exports = { onTaskCompleted() { while (true) {} } };`);

  const pluginManager = new PluginManager(pluginsDir);
  const pluginList = pluginManager.reload();
  assert(pluginList.length === 3 && pluginList.every((p) => p.apiVersion === 2), 'v2 plugins loaded');
  const v2Task = makeTask({ id: 'v2-task', url: 'https://secret.example/private.zip', filename: 'private.zip', status: 'completed' });
  const v2Actions = await pluginManager.runHook('onTaskCompleted', v2Task);
  const readerActions = v2Actions.filter((a) => a.notify?.startsWith('denied-ok'));
  assert(readerActions.length === 1, `reader notify action returned: ${JSON.stringify(v2Actions)}`);
  assert(readerActions[0].notify === 'denied-ok/undefined/undefined/undefined', `v2 sandbox hides require/process/fetch and blocks moveTo: ${readerActions[0].notify}`);
  const readerAction = v2Actions.find((a) => a.copyTo === pluginCopy);
  assert(Boolean(readerAction), 'reader copyTo action returned');
  assert(pluginManager.getLogs('reader').some((line) => line.includes('url=https://secret.example/private.zip')), 'task:read allows url and host.log captured');
  assert(!v2Actions.some((a) => a.moveTo), 'undeclared moveTo never reaches host actions');
  const minimalInfo = pluginManager.list().find((p) => p.id === 'minimal')!;
  assert(minimalInfo.runCount === 1 && minimalInfo.failureCount === 0, 'plugin without task:read gets minimal task summary only');
  const slowStart = Date.now();
  await pluginManager.runHook('onTaskCompleted', v2Task);
  const slowInfo = pluginManager.list().find((p) => p.id === 'slow')!;
  assert((slowInfo.failureCount ?? 0) >= 1 && Boolean(slowInfo.lastError?.includes('超时')), `slow plugin terminated by timeout: ${slowInfo.lastError}`);
  assert(Date.now() - slowStart >= 2500, 'timeout waited for configured window');
  pluginManager.setEnabled('slow', false);
  pluginManager.setEnabled('reader', false);
  assert(pluginManager.list().find((p) => p.id === 'reader')!.enabled === false, 'setEnabled disables plugin');
  const actionsDisabled = await pluginManager.runHook('onTaskCompleted', v2Task);
  assert(!actionsDisabled.some((a) => a.copyTo === pluginCopy), 'disabled plugin does not run');
  const reloadedManager = new PluginManager(pluginsDir);
  const reloadedPlugins = reloadedManager.reload();
  assert(reloadedPlugins.find((p) => p.id === 'reader')!.enabled === false, 'enable state persisted');
  reloadedManager.setEnabled('reader', true);
  const srcFile = path.join(workDir, 'v2-src', 'private.zip');
  await fsp.mkdir(path.dirname(srcFile), { recursive: true });
  await fsp.writeFile(srcFile, 'zip-bytes');
  const readerRelevantActions = v2Actions.filter((a) => a.notify?.startsWith('denied-ok') || a.copyTo === pluginCopy);
  const appliedV2 = await applyPluginFileActions({ ...v2Task, savePath: srcFile }, readerRelevantActions);
  assert(appliedV2.notices.some((notice) => notice.includes('denied-ok')), 'v2 notify applied');
  assert(fs.existsSync(path.join(pluginCopy, 'private.zip')), 'v2 copyTo applied');

  // ============ 8. TaskRunner queue reorder / batch edit / cleanup / paused ============
  const qdir = path.join(workDir, 'queue-dl');
  const qrunner = new TaskRunner({
    userDataDir: path.join(workDir, 'queue-ud'),
    downloadDir: qdir,
    maxConnections: 1,
    minSegmentBytes: 64 * 1024,
    maxConcurrentTasks: 1,
  });
  try {
    const future = new Date(Date.now() + 3600_000).toISOString();
    const mk = (name: string, extra: Record<string, unknown> = {}) =>
      qrunner.addFromCapture(
        { kind: 'direct', url: `https://example.com/${name}`, suggestedFilename: name, saveDir: qdir, scheduledAt: future, ...extra },
        { skipDedupe: true },
      );
    const qa = await mk('a.bin');
    const qb = await mk('b.bin');
    const qc = await mk('c.bin');
    const qp = await mk('p.bin', { startPaused: true });
    assert(qa.status === 'queued' && qb.status === 'queued' && qc.status === 'queued' && qp.status === 'paused', 'queue fixture statuses');
    const effectiveOrder = (): string[] => {
      const tasks = qrunner.list().filter((task) => task.status === 'queued');
      return tasks
        .sort((x, y) => (x.priority ?? 1) - (y.priority ?? 1) || (x.queueOrder ?? 999999) - (y.queueOrder ?? 999999))
        .map((task) => task.filename);
    };
    assert(effectiveOrder().join(',') === 'a.bin,b.bin,c.bin', `initial queue order: ${effectiveOrder().join(',')}`);
    qrunner.moveTaskInQueue(qc.id, 'up');
    assert(effectiveOrder().join(',') === 'a.bin,c.bin,b.bin', `move up swaps adjacent queue slots: ${effectiveOrder().join(',')}`);
    qrunner.moveTaskInQueue(qa.id, 'down');
    assert(effectiveOrder().join(',') === 'c.bin,a.bin,b.bin', `move down swaps adjacent queue slots: ${effectiveOrder().join(',')}`);
    qrunner.reorderQueueTask(qb.id, qc.id);
    assert(effectiveOrder()[0] === 'b.bin' && effectiveOrder().join(',') === 'b.bin,c.bin,a.bin', `drag reorder inserts before target: ${effectiveOrder().join(',')}`);
    let moveRejected = false;
    try {
      qrunner.moveTaskInQueue(qp.id, 'up');
    } catch {
      moveRejected = true;
    }
    assert(moveRejected, 'non-queued task rejects queue move');

    const batchDir = path.join(workDir, 'batch-dir');
    const batchRes = qrunner.batchUpdate([qa.id, qb.id], { priority: 0, category: 'archive', saveDir: batchDir });
    assert(batchRes.updated === 2 && batchRes.tasks.every((task) => task.priority === 0 && task.category === 'archive'), 'batch priority/category updated');
    assert(batchRes.tasks.every((task) => path.dirname(task.savePath) === path.resolve(batchDir) && fs.existsSync(path.dirname(task.savePath))), 'batch saveDir applied and created');
    const skipDir = qrunner.batchUpdate([qp.id], { saveDir: batchDir });
    assert(skipDir.updated === 0 && skipDir.skipped === 1, 'batch saveDir skipped for non-queued task');
    const pausedPriority = qrunner.batchUpdate([qp.id], { priority: 2 });
    assert(pausedPriority.updated === 1 && pausedPriority.tasks[0].priority === 2, 'batch priority still applies to paused task');

    // cleanup expired: cancel a task, age it, then remove it with its file
    await fsp.writeFile(qc.savePath, 'expired-bytes');
    await qrunner.cancel(qc.id);
    const cancelled = qrunner.get(qc.id)!;
    assert(cancelled.status === 'cancelled', 'queue fixture cancelled');
    const internal = qrunner as unknown as { tasks: Map<string, DownloadTask> };
    const raw = internal.tasks.get(qc.id)!;
    raw.updatedAt = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
    const cleanupRes = await qrunner.cleanupExpiredTasks({ retentionDays: 30, deleteFiles: true });
    assert(cleanupRes.removed === 1 && cleanupRes.deletedFiles === 1, `cleanup removed expired task and file: ${JSON.stringify(cleanupRes)}`);
    assert(!qrunner.get(qc.id) && !fs.existsSync(qc.savePath), 'expired task and file deleted');
  } finally {
    qrunner.shutdownEngines();
  }

  // ============ 9. API new routes + CLI/MCP surface ============
  let cleanupCalled = 0;
  let enableCalled: Array<{ id: string; enabled: boolean }> = [];
  let lastBatch: unknown = null;
  let lastMove: unknown = null;
  let lastReorder: unknown = null;
  let lastRuleOrder: string[] | null = null;
  const apiPort = 18820;
  const apiServer = new LocalApiServer({
    port: apiPort,
    token: 'v20-token',
    requireToken: true,
    onCapture: async () => ({ id: 'cap' }),
    tasks: {
      list: () => [makeTask({ id: 't1', status: 'queued', queueOrder: 1 })],
      get: (id) => (id === 't1' ? makeTask({ id: 't1', status: 'queued' }) : undefined),
      create: async (body) => ({ id: 'new-task', ...body }),
      pause: async () => undefined,
      resume: async () => undefined,
      retry: async () => undefined,
      remove: async () => undefined,
      move: (id, direction) => {
        lastMove = { id, direction };
        return makeTask({ id, status: 'queued', queueOrder: 2 });
      },
      reorder: (id, targetTaskId) => {
        lastReorder = { id, targetTaskId };
        return makeTask({ id, status: 'queued', queueOrder: 1 });
      },
      batch: (ids, patch) => {
        lastBatch = { ids, patch };
        return { updated: ids.length, skipped: 0, tasks: ids.map((id) => makeTask({ id })) };
      },
    },
    settings: { get: () => ({ language: 'zh' }), update: async (partial) => partial },
    rules: {
      list: () => [],
      save: (rule) => ({ rule, rules: [] }),
      remove: () => true,
      saveAll: (rules) => rules,
      preview: (url, source) => resolveRule([], { url, filename: filenameFromUrl(url), source: (source as 'manual') || 'manual' }, { downloadDir: 'D:\\Downloads' }),
      reorder: (ids) => {
        lastRuleOrder = ids;
        return ids.map((id) => ({ id }));
      },
      listHits: () => [{ id: 'hit-1', ruleId: 'r1', url: 'https://example.com/a.zip' }],
    },
    plugins: {
      list: () => [],
      reload: () => [],
      setEnabled: (id, enabled) => {
        enableCalled.push({ id, enabled });
        return [{ id, enabled }];
      },
    },
    webhooks: {
      list: () => [{ id: 'wh-1', status: 'failed' }],
      replay: (id) => (id === 'wh-1' ? { id, status: 'pending' } : null),
      remove: (id) => id === 'wh-1',
    },
    cleanup: async () => {
      cleanupCalled += 1;
      return { removed: 2, deletedFiles: 0, retentionDays: 30 };
    },
  });
  await apiServer.start();
  const authHeaders = { Authorization: 'Bearer v20-token', 'Content-Type': 'application/json' };
  const api = (route: string, init?: RequestInit) => fetch(`http://127.0.0.1:${apiPort}${route}`, { ...init, headers: { ...authHeaders, ...(init?.headers || {}) } });
  try {
    const batchRes = await api('/tasks/batch', { method: 'POST', body: JSON.stringify({ ids: ['t1', 't2'], patch: { priority: 0, category: 'archive' } }) });
    const batchJson = (await batchRes.json()) as { ok: boolean; updated: number };
    assert(batchRes.ok && batchJson.updated === 2 && (lastBatch as { ids?: string[] }).ids?.length === 2, 'API /tasks/batch');
    const moveRes = await api('/tasks/t1/move', { method: 'POST', body: JSON.stringify({ direction: 'up' }) });
    assert(moveRes.ok && (lastMove as { direction?: string }).direction === 'up', 'API /tasks/:id/move');
    const reorderRes = await api('/tasks/t1/reorder', { method: 'POST', body: JSON.stringify({ targetTaskId: 't2' }) });
    assert(reorderRes.ok && (lastReorder as { targetTaskId?: string }).targetTaskId === 't2', 'API /tasks/:id/reorder');
    const badMove = await api('/tasks/t1/move', { method: 'POST', body: JSON.stringify({ direction: 'sideways' }) });
    assert(badMove.status === 400, 'API move validates direction');
    const hitsRes = await api('/rules/hits');
    const hitsJson = (await hitsRes.json()) as { hits: Array<{ id: string }> };
    assert(hitsRes.ok && hitsJson.hits[0].id === 'hit-1', 'API /rules/hits');
    const rulesReorderRes = await api('/rules/reorder', { method: 'POST', body: JSON.stringify({ ids: ['r2', 'r1'] }) });
    assert(rulesReorderRes.ok && (lastRuleOrder as unknown as string[] | null)?.join(',') === 'r2,r1', 'API /rules/reorder');
    const enableRes = await api('/plugins/reader/enable', { method: 'POST', body: JSON.stringify({ enabled: false }) });
    assert(enableRes.ok && enableCalled.length === 1 && enableCalled[0].enabled === false, 'API /plugins/:id/enable');
    const deliveriesRes = await api('/webhooks/deliveries');
    const deliveriesJson = (await deliveriesRes.json()) as { deliveries: Array<{ id: string }> };
    assert(deliveriesRes.ok && deliveriesJson.deliveries[0].id === 'wh-1', 'API GET /webhooks/deliveries');
    const replayRes = await api('/webhooks/deliveries/wh-1/replay', { method: 'POST', body: '{}' });
    const replayJson = (await replayRes.json()) as { delivery: { status: string } };
    assert(replayRes.ok && replayJson.delivery.status === 'pending', 'API replay webhook delivery');
    const deleteRes = await api('/webhooks/deliveries/wh-1', { method: 'DELETE' });
    assert(deleteRes.ok, 'API DELETE webhook delivery');
    const cleanupRes = await api('/maintenance/cleanup', { method: 'POST', body: '{}' });
    const cleanupJson = (await cleanupRes.json()) as { result: { removed: number } };
    assert(cleanupRes.ok && cleanupCalled === 1 && cleanupJson.result.removed === 2, 'API /maintenance/cleanup');
    const noAuth = await fetch(`http://127.0.0.1:${apiPort}/maintenance/cleanup`, { method: 'POST', body: '{}' });
    assert(noAuth.status === 401, 'API cleanup requires token');

    const cliEnv = { LOCALDM_PORT: String(apiPort), LOCALDM_TOKEN: 'v20-token' };
    const help = await runCli(['--help'], cliEnv);
    assert(help.code === 0 && help.stdout.includes('webhooks') && help.stdout.includes('batch') && help.stdout.includes('cleanup'), 'CLI help lists v2 commands');
    const cliBatch = await runCli(['batch', '--priority', '0', 't1', 't2', '--json'], cliEnv);
    assert(cliBatch.code === 0 && JSON.parse(cliBatch.stdout).updated === 2, `CLI batch: ${cliBatch.stderr}`);
    const cliHits = await runCli(['rules', 'hits', '--json'], cliEnv);
    assert(cliHits.code === 0 && JSON.parse(cliHits.stdout).hits[0].id === 'hit-1', `CLI rules hits: ${cliHits.stderr}`);
    const cliCleanup = await runCli(['cleanup', '--json'], cliEnv);
    assert(cliCleanup.code === 0 && JSON.parse(cliCleanup.stdout).result.removed === 2, `CLI cleanup: ${cliCleanup.stderr}`);
    const cliWebhooks = await runCli(['webhooks', 'list', '--json'], cliEnv);
    assert(cliWebhooks.code === 0 && JSON.parse(cliWebhooks.stdout).deliveries[0].id === 'wh-1', `CLI webhooks list: ${cliWebhooks.stderr}`);

    const mcp = startMcp(cliEnv);
    try {
      mcp.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'smoke-v20', version: '1' } } });
      const init = await mcp.next(1);
      const initResult = init.result as { serverInfo: { name: string; version: string } };
      assert(initResult.serverInfo.name === 'localdm-mcp' && initResult.serverInfo.version === '2.0.0', 'MCP initialize version 2.0.0');
      mcp.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      const tools = await mcp.next(2);
      const toolNames = ((tools.result as { tools: Array<{ name: string }> }).tools).map((tool) => tool.name);
      for (const required of [
        'localdm_set_plugin_enabled',
        'localdm_update_settings',
        'localdm_move_task',
        'localdm_reorder_task',
        'localdm_batch_update_tasks',
        'localdm_wait_task',
        'localdm_list_webhook_deliveries',
        'localdm_replay_webhook_delivery',
        'localdm_test_webhook',
        'localdm_reorder_rules',
        'localdm_list_rule_hits',
        'localdm_run_cleanup',
      ]) {
        assert(toolNames.includes(required), `MCP exposes ${required}`);
      }
      mcp.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'localdm_move_task', arguments: { id: 't1', direction: 'down' } } });
      const moveCall = await mcp.next(3);
      const moveCallResult = moveCall.result as { isError: boolean; content: Array<{ text: string }> };
      assert(moveCallResult.isError === false && (lastMove as { direction?: string }).direction === 'down', 'MCP move_task calls API');
      mcp.send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'localdm_run_cleanup', arguments: {} } });
      const cleanupCall = await mcp.next(4);
      const cleanupCallResult = cleanupCall.result as { isError: boolean; content: Array<{ text: string }> };
      assert(cleanupCallResult.isError === false && cleanupCalled === 3, `MCP run_cleanup calls API: called=${cleanupCalled}`);
    } finally {
      mcp.child.kill();
    }
  } finally {
    await apiServer.stop();
  }

  await fsp.rm(workDir, { recursive: true, force: true });
  console.log('smoke-v20: OK');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});