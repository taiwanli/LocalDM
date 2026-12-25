import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { TaskRunner } from '../electron/engine/taskRunner';
import {
  CHECKSUM_MANIFEST_NAME,
  isAllTasksSettledForPower,
  moveEntryToDir,
  sha256Directory,
} from '../electron/engine/postComplete';
import {
  effectiveScheduledLimit,
  isWithinDailyWindow,
  msUntilScheduleChange,
  parseHHMM,
} from '../shared/schedule';
import { isRetryableError, retryDelayForAttempt } from '../shared/retryPolicy';
import {
  compareVersions,
  downloadUpdateAsset,
  extractChecksumForAsset,
  fetchLatestRelease,
  fetchTextAsset,
  findChecksumAsset,
  isAllowedUpdateUrl,
  parseLatestRelease,
  pickInstallerAsset,
  type UpdateAsset,
} from '../electron/updater';
import { LocalApiServer } from '../electron/api/server';
import { deleteTaskLog, initLogger, logTask, taskLogPath } from '../electron/logger';
import { startRangeServer, ensurePayload } from './local-test-server';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`[smoke-v12] ${message}`);
}

async function waitFor(predicate: () => boolean, timeoutMs = 20000, label = 'cond'): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  throw new Error(`timeout ${label}`);
}

async function main(): Promise<void> {
  const payload = ensurePayload();
  const workDir = path.join(process.cwd(), 'scripts', '.tmp-v12');
  await fsp.rm(workDir, { recursive: true, force: true });
  await fsp.mkdir(workDir, { recursive: true });

  // ---------- retry policy ----------
  assert(isRetryableError('socket hang up') === true, 'network error retryable');
  assert(isRetryableError('') === true, 'empty error retryable');
  assert(isRetryableError('[DiskSpace] 磁盘空间不足：需要 1 GB') === false, 'disk full non-retryable');
  assert(isRetryableError('HTTP 404 Not Found') === false, '404 non-retryable');
  assert(isRetryableError('HTTP 410 Gone') === false, '410 non-retryable');
  assert(isRetryableError('yt-dlp not found') === false, 'missing yt-dlp non-retryable');
  assert(isRetryableError('HTTP 503 Service Unavailable') === true, '503 retryable');
  assert(isRetryableError('HTTP 429 Too Many Requests') === true, '429 retryable');
  assert(retryDelayForAttempt(1000, 1) === 1000, 'backoff attempt1');
  assert(retryDelayForAttempt(1000, 2) === 2000, 'backoff attempt2');
  assert(retryDelayForAttempt(1000, 3) === 4000, 'backoff attempt3');
  assert(retryDelayForAttempt(100000, 10, 60000) === 60000, 'backoff capped');

  // ---------- schedule helpers ----------
  assert(parseHHMM('09:30') === 570, 'parseHHMM');
  assert(parseHHMM('24:00') === null && parseHHMM('abc') === null && parseHHMM('9:5') === null, 'parseHHMM invalid');
  assert(isWithinDailyWindow(600, 540, 1080) === true, 'inside day window');
  assert(isWithinDailyWindow(1100, 540, 1080) === false, 'outside day window');
  assert(isWithinDailyWindow(23 * 60, 22 * 60, 6 * 60) === true, 'cross-midnight inside');
  assert(isWithinDailyWindow(3 * 60, 22 * 60, 6 * 60) === true, 'cross-midnight early morning');
  assert(isWithinDailyWindow(12 * 60, 22 * 60, 6 * 60) === false, 'cross-midnight outside');
  const base = {
    globalSpeedLimitBps: 0,
    scheduleEnabled: true,
    scheduleStart: '09:00',
    scheduleEnd: '18:00',
    scheduleLimitBps: 500 * 1024,
  };
  const at10 = new Date(2026, 0, 1, 10, 0, 0);
  const at20 = new Date(2026, 0, 1, 20, 0, 0);
  assert(effectiveScheduledLimit(base, at10) === 500 * 1024, 'schedule limit inside window');
  assert(effectiveScheduledLimit(base, at20) === 0, 'schedule limit outside window');
  assert(
    effectiveScheduledLimit({ ...base, globalSpeedLimitBps: 100 * 1024 }, at10) === 100 * 1024,
    'manual cap tighter than schedule wins',
  );
  assert(effectiveScheduledLimit({ ...base, scheduleEnabled: false }, at10) === 0, 'disabled schedule');
  const nextChange = msUntilScheduleChange(base, at10);
  assert(nextChange !== null && Math.abs(nextChange - 8 * 3600 * 1000) <= 1000, `msUntilScheduleChange=${nextChange}`);

  // ---------- directory checksum manifest ----------
  const dirTask = path.join(workDir, 'dir-task');
  await fsp.mkdir(path.join(dirTask, 'sub'), { recursive: true });
  await fsp.writeFile(path.join(dirTask, 'b.txt'), 'bravo');
  await fsp.writeFile(path.join(dirTask, 'a.txt'), 'alpha');
  await fsp.writeFile(path.join(dirTask, 'sub', 'c.txt'), 'charlie');
  const first = await sha256Directory(dirTask);
  assert(first.fileCount === 3, `dir fileCount=${first.fileCount}`);
  const manifest = await fsp.readFile(first.manifestPath, 'utf8');
  const lines = manifest.trim().split('\n');
  assert(lines.length === 3, 'manifest has 3 lines');
  assert(lines[0].endsWith('  a.txt'), `first manifest line=${lines[0]}`);
  assert(lines[1].endsWith('  b.txt'), 'second line sorted');
  assert(lines[2].endsWith('  sub/c.txt'), 'third line relative posix path');
  assert(
    first.manifestSha256 === crypto.createHash('sha256').update(manifest, 'utf8').digest('hex'),
    'manifest sha matches content',
  );
  assert(path.basename(first.manifestPath) === CHECKSUM_MANIFEST_NAME, 'manifest file name');
  const second = await sha256Directory(dirTask);
  assert(second.manifestSha256 === first.manifestSha256 && second.fileCount === 3, 'manifest excludes checksums.txt on rerun');
  // Archive a whole directory with dedupe.
  const archRoot = path.join(workDir, 'arch-dir');
  const movedDir = await moveEntryToDir(dirTask, archRoot, 'bundle');
  assert(movedDir === path.join(archRoot, 'bundle'), `movedDir=${movedDir}`);
  assert(fs.existsSync(path.join(movedDir, CHECKSUM_MANIFEST_NAME)) && !fs.existsSync(dirTask), 'dir moved');
  const dirTask2 = path.join(workDir, 'dir-task');
  await fsp.mkdir(dirTask2, { recursive: true });
  await fsp.writeFile(path.join(dirTask2, 'x.txt'), 'x');
  const movedDir2 = await moveEntryToDir(dirTask2, archRoot, 'bundle');
  assert(movedDir2 !== movedDir && fs.existsSync(movedDir2), `dir dedupe dest=${movedDir2}`);
  // Scheduled queued tasks do not block power actions.
  const futureIso = new Date(Date.now() + 3600_000).toISOString();
  assert(
    isAllTasksSettledForPower([{ status: 'completed' }, { status: 'queued', scheduledAt: futureIso }]),
    'future scheduled task ignored by power policy',
  );
  assert(
    !isAllTasksSettledForPower([{ status: 'completed' }, { status: 'queued' }]),
    'unscheduled queued still blocks',
  );

  // ---------- updater helpers ----------
  assert(compareVersions('1.10.0', '1.9.9') > 0, 'compare semver numeric');
  assert(compareVersions('v1.0.1', '1.0.1') === 0, 'compare v prefix');
  assert(compareVersions('1.0.0-beta', '1.0.0') < 0, 'prerelease lower');
  const assetName = 'LocalDM Setup 1.0.2.exe';
  const assetUrl = 'https://github.com/taiwanli/LocalDM/releases/download/v1.0.2/LocalDM%20Setup%201.0.2.exe';
  const releaseJson = {
    tag_name: 'v1.0.2',
    body: 'Release notes',
    html_url: 'https://github.com/taiwanli/LocalDM/releases/tag/v1.0.2',
    published_at: '2026-12-24T00:00:00Z',
    assets: [
      { name: 'LocalDM Setup 1.0.2.exe', size: 10, browser_download_url: assetUrl },
      { name: 'LocalDM Setup 1.0.2.exe.blockmap', size: 2, browser_download_url: assetUrl + '.blockmap' },
      { name: 'checksums.txt', size: 78, browser_download_url: 'https://github.com/taiwanli/LocalDM/releases/download/v1.0.2/checksums.txt' },
    ],
  };
  const info = parseLatestRelease(releaseJson, '1.0.1');
  assert(info.hasUpdate && info.latestVersion === '1.0.2', 'release has update');
  assert(info.checksumAsset === 'checksums.txt', 'checksum asset detected');
  const picked = pickInstallerAsset(info.assets);
  assert(picked?.name === assetName, `picked=${picked?.name}`);
  assert(parseLatestRelease({ ...releaseJson, tag_name: 'v1.0.1' }, '1.0.1').hasUpdate === false, 'same version no update');
  assert(findChecksumAsset(info.assets)?.name === 'checksums.txt', 'findChecksumAsset');
  const fakeUpdaterHash = crypto.createHash('sha256').update(payload.subarray(0, 8192)).digest('hex');
  const checksumText = `${'0'.repeat(64)}  other.exe\n${fakeUpdaterHash}  LocalDM Setup 1.0.2.exe\n`;
  assert(extractChecksumForAsset(checksumText, assetName) === fakeUpdaterHash, 'extract checksum by name');
  assert(extractChecksumForAsset(checksumText, 'unknown.exe') === null, 'extract missing name null');
  assert(extractChecksumForAsset(`${fakeUpdaterHash}\n`, assetName) === fakeUpdaterHash, 'extract bare hash');
  assert(isAllowedUpdateUrl(assetUrl) === true, 'allowed github release url');
  assert(isAllowedUpdateUrl('https://objects.githubusercontent.com/abc') === true, 'allowed objects url');
  assert(isAllowedUpdateUrl('https://evil.example.com/LocalDM.exe') === false, 'reject evil host');
  assert(isAllowedUpdateUrl('http://github.com/taiwanli/LocalDM/releases/download/v1/a.exe') === false, 'reject http');
  const asset: UpdateAsset = { name: assetName, url: assetUrl, size: payload.subarray(0, 8192).length };
  const fetchCalls: string[] = [];
  const smallBytes = new Uint8Array(payload.subarray(0, 8192)).slice();
  const fakeFetch = async (input: string): Promise<Response> => {
    fetchCalls.push(input);
    if (input.includes('api.github.com')) return new Response(JSON.stringify(releaseJson), { status: 200 });
    if (input.endsWith('checksums.txt')) return new Response(checksumText, { status: 200 });
    return new Response(smallBytes, {
      status: 200,
      headers: { 'content-length': String(smallBytes.byteLength) },
    });
  };
  const fetchedInfo = await fetchLatestRelease(fakeFetch, '1.0.1');
  assert(fetchedInfo.latestVersion === '1.0.2' && fetchCalls[0].includes('api.github.com'), 'fetchLatestRelease');
  const progressPercents: number[] = [];
  const downloadedPath = await downloadUpdateAsset(fakeFetch, asset, path.join(workDir, 'updates'), (p) =>
    progressPercents.push(p.percent),
  );
  assert(fs.existsSync(downloadedPath), 'downloaded update exists');
  assert((await fsp.readFile(downloadedPath)).equals(Buffer.from(payload.subarray(0, 8192))), 'downloaded bytes match');
  assert(progressPercents[progressPercents.length - 1] === 100, 'progress reached 100');
  const fetchedText = await fetchTextAsset(fakeFetch, {
    name: 'checksums.txt',
    url: 'https://github.com/taiwanli/LocalDM/releases/download/v1.0.2/checksums.txt',
    size: 0,
  });
  assert(extractChecksumForAsset(fetchedText, assetName) === fakeUpdaterHash, 'fetchTextAsset + checksum');
  let rejected = false;
  try {
    await downloadUpdateAsset(fakeFetch, { ...asset, url: 'https://evil.example.com/a.exe' }, path.join(workDir, 'updates'));
  } catch {
    rejected = true;
  }
  assert(rejected, 'download rejects unlisted host');
  let badHttp = false;
  try {
    await fetchLatestRelease(async () => new Response('{}', { status: 404 }), '1.0.1');
  } catch {
    badHttp = true;
  }
  assert(badHttp, 'fetchLatestRelease surfaces HTTP errors');

  // ---------- logger rotation & task log deletion ----------
  const logWork = path.join(workDir, 'logs-ud');
  initLogger(logWork);
  const big = 'L'.repeat(700_000);
  logTask('rotate-test', big);
  logTask('rotate-test', big);
  // Rotation happens before a write once the file already exceeds the 1 MB limit.
  logTask('rotate-test', big);
  assert(fs.existsSync(taskLogPath('rotate-test')), 'task log exists');
  assert(fs.existsSync(`${taskLogPath('rotate-test')}.1`), 'task log rotated to .1');
  await deleteTaskLog('rotate-test');
  assert(!fs.existsSync(taskLogPath('rotate-test')) && !fs.existsSync(`${taskLogPath('rotate-test')}.1`), 'task log deleted with backup');

  // ---------- TaskRunner: retry classification, schedule, duplicates, retryNow ----------
  const server = await startRangeServer(payload, 18796);
  const notFoundServer = http.createServer((_req, res) => {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('missing');
  });
  await new Promise<void>((resolve) => notFoundServer.listen(18797, '127.0.0.1', resolve));
  try {
    const runner = new TaskRunner({
      userDataDir: path.join(workDir, 'ud'),
      downloadDir: path.join(workDir, 'dl'),
      maxConnections: 2,
      minSegmentBytes: 256 * 1024,
      maxConcurrentTasks: 2,
      maxRetryCount: 3,
      retryDelayMs: 10,
    });

    // 404 is non-retryable: fail quickly with retryCount still 0.
    const missing = await runner.addFromCapture({
      kind: 'direct',
      url: 'http://127.0.0.1:18797/nope',
      startPaused: true,
      priority: 0,
    });
    assert(missing.status === 'paused' && missing.priority === 0, 'paused + priority stored');
    await runner.resume(missing.id);
    await waitFor(() => runner.get(missing.id)?.status === 'failed', 10000, '404 failed');
    const missingFailed = runner.get(missing.id)!;
    assert((missingFailed.retryCount ?? 0) === 0, `non-retryable did not retry: retryCount=${missingFailed.retryCount}`);
    assert(/404/.test(missingFailed.error || ''), `404 error surfaced: ${missingFailed.error}`);
    // retryNow re-queues and tries again (still fails, budget reset remains 0).
    const beforeRetry = Date.now();
    await runner.retryNow(missing.id);
    await waitFor(() => runner.get(missing.id)?.status === 'failed' && Date.now() - beforeRetry > 50, 10000, 'retryNow refailed');
    assert((runner.get(missing.id)?.retryCount ?? 0) === 0, 'retryNow resets retry budget');

    // Scheduled task waits until scheduledAt, then starts automatically and completes.
    const when = new Date(Date.now() + 1200).toISOString();
    const scheduled = await runner.addFromCapture({
      kind: 'direct',
      url: 'http://127.0.0.1:18796/scheduled',
      scheduledAt: when,
    });
    assert(scheduled.status === 'queued', `scheduled initial status=${scheduled.status}`);
    await new Promise((resolve) => setTimeout(resolve, 450));
    assert(runner.get(scheduled.id)?.status === 'queued', 'scheduled task not started early');
    await waitFor(() => runner.get(scheduled.id)?.status === 'completed', 20000, 'scheduled completed');
    assert(Date.now() - Date.parse(when) >= 0, 'scheduled started after scheduledAt');

    // Duplicate detection sees the completed task by URL.
    const dup = runner.findDuplicates('http://127.0.0.1:18796/scheduled');
    assert(dup.completed.length === 1 && dup.active.length === 0, `duplicate counts=${dup.completed.length}/${dup.active.length}`);
    const other = runner.findDuplicates('http://127.0.0.1:18796/other');
    assert(other.completed.length === 0 && other.active.length === 0, 'unrelated url not duplicate');

    // createTask forwards priority/expectedSha256/saveDir/startPaused/mediaQuality.
    const customDir = path.join(workDir, 'custom-save');
    const created = await runner.createTask({
      url: 'http://127.0.0.1:18796/custom',
      priority: 0,
      expectedSha256: 'a'.repeat(64),
      saveDir: customDir,
      startPaused: true,
      mediaQuality: '720',
    });
    const createdNow = runner.get(created.id)!;
    assert(createdNow.status === 'paused' && createdNow.priority === 0, 'createTask priority/paused');
    assert(createdNow.expectedSha256 === 'a'.repeat(64), 'createTask expectedSha256');
    assert(createdNow.mediaQuality === '720', `createTask mediaQuality=${createdNow.mediaQuality}`);
    assert(createdNow.savePath.startsWith(customDir), `createTask saveDir=${createdNow.savePath}`);
  } finally {
    server.close();
    notFoundServer.close();
  }

  // ---------- Local API additions: stats, tools, retry, extended create body ----------
  const createdBodies: Array<Record<string, unknown>> = [];
  let retriedId = '';
  const api = new LocalApiServer({
    port: 18798,
    token: 'smoke-token',
    requireToken: false,
    getRequireToken: () => false,
    onCapture: async () => ({ ok: true }),
    version: () => '9.9.9',
    stats: () => ({ total: 3, byStatus: { completed: 2, downloading: 1 }, totalSpeedBps: 1234 }),
    tools: async () => [{ kind: 'yt-dlp', version: '2026.01.01' }],
    tasks: {
      list: () => [],
      get: (id) => (id === 't1' ? { id: 't1', status: 'failed' } : undefined),
      create: async (body) => {
        createdBodies.push(body as unknown as Record<string, unknown>);
        return { id: 'new-task', ...body };
      },
      pause: async () => undefined,
      resume: async () => undefined,
      retry: async (id) => {
        retriedId = id;
      },
      remove: async () => undefined,
    },
  });
  await api.start();
  try {
    const health = (await (await fetch('http://127.0.0.1:18798/health')).json()) as { version?: string };
    assert(health.version === '9.9.9', 'health includes version');
    const statsRes = await fetch('http://127.0.0.1:18798/stats');
    const statsJson = (await statsRes.json()) as { ok: boolean; stats: { total: number } };
    assert(statsRes.status === 200 && statsJson.stats.total === 3, 'GET /stats');
    const toolsJson = (await (await fetch('http://127.0.0.1:18798/tools')).json()) as {
      tools: Array<{ kind: string }>;
    };
    assert(toolsJson.tools[0].kind === 'yt-dlp', 'GET /tools');
    const retryRes = await fetch('http://127.0.0.1:18798/tasks/t1/retry', { method: 'POST' });
    assert(retryRes.status === 200 && retriedId === 't1', 'POST /tasks/:id/retry');
    const missingRes = await fetch('http://127.0.0.1:18798/tasks/unknown/retry', { method: 'POST' });
    assert(missingRes.status === 404, 'retry unknown task 404');
    const scheduledIso = new Date(Date.now() + 7200_000).toISOString();
    const createRes = await fetch('http://127.0.0.1:18798/tasks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://example.com/f.bin',
        priority: 0,
        expectedSha256: 'b'.repeat(64),
        saveDir: 'D:\\dl',
        mediaQuality: '1080',
        startPaused: true,
        scheduledAt: scheduledIso,
      }),
    });
    assert(createRes.status === 201 || createRes.status === 200, `POST /tasks status=${createRes.status}`);
    const body = createdBodies[0];
    assert(body.priority === 0 && body.expectedSha256 === 'b'.repeat(64), 'create forwards priority/expectedSha256');
    assert(body.saveDir === 'D:\\dl' && body.mediaQuality === '1080', 'create forwards saveDir/mediaQuality');
    assert(body.startPaused === true && body.scheduledAt === scheduledIso, 'create forwards startPaused/scheduledAt');
  } finally {
    await api.stop();
  }

  console.log('smoke-v12: OK');
  console.log('  retry classification + exponential backoff ok');
  console.log('  schedule window + effective limit helpers ok');
  console.log('  directory checksum manifest + directory archive dedupe ok');
  console.log('  updater semver/release/checksum/download ok');
  console.log('  logger rotation + task log deletion ok');
  console.log('  runner non-retryable 404, retryNow, scheduled start, duplicates, createTask ok');
  console.log('  local API stats/tools/retry/extended create ok');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});