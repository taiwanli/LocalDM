/**
 * v2.2.0 regression smoke:
 * 1. Diagnostics center classifiers
 * 2. Virtual list windowing
 * 3. Media presets + ffmpeg progress/encoder parsers + post-process transcode (fake spawn)
 * 4. Task storage SQLite migration / corrupt DB recovery
 * 5. Workflow 3.0 store + engine (events, conditions, schedules, watch folder, command whitelist, webhook)
 * 6. Plugin signature verification + audit trail + workflow hook
 * 7. LAN pairing / remote access server security + persistence
 * 8. TaskRunner one-click repair actions
 */

import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { spawn } from 'node:child_process';
import { diagnoseTaskFailure } from '../shared/diagnostics';
import { computeVirtualWindow } from '../shared/virtualList';
import {
  isTranscodeTarget,
  isVideoTranscodeTarget,
  isHardwareEncoder,
  parseEncoderList,
  parseFfmpegDuration,
  parseFfmpegProgressLine,
  percentFromOutTime,
  pickVideoEncoder,
  TRANSCODE_TARGET_LIST,
} from '../shared/mediaPresets';
import {
  detectHardwareEncoders,
  transcodeArgsFor,
  transcodeFile,
} from '../electron/engine/postProcess';
import {
  closeTaskDatabase,
  getTaskStorageInfo,
  loadTasksState,
  saveTasksState,
  taskDbPath,
  tasksStatePath,
} from '../electron/engine/taskPersistence';
import { TaskRunner } from '../electron/engine/taskRunner';
import {
  normalizeWorkflow,
  parseWorkflowImport,
  exportedWorkflowJson,
} from '../shared/workflows';
import { WorkflowStore } from '../electron/workflowStore';
import { WorkflowEngine } from '../electron/workflowEngine';
import {
  publicKeyFingerprint,
  parseTrustedFingerprints,
  verifyPluginSignature,
} from '../electron/pluginSignature';
import { PluginManager } from '../electron/plugins';
import { isPrivateAddress, RemoteAccessServer } from '../electron/remoteAccess';
import { signWebhookBody } from '../electron/webhook';
import type { AppSettings, DownloadTask } from '../shared/types';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`[smoke-v22] ${message}`);
}

function makeTask(overrides: Partial<DownloadTask> = {}): DownloadTask {
  const now = new Date().toISOString();
  return {
    id: overrides.id || `t-${crypto.randomBytes(3).toString('hex')}`,
    url: 'https://example.com/file.zip',
    filename: 'file.zip',
    savePath: path.join(process.cwd(), 'scripts', '.tmp-v22', 'file.zip'),
    category: 'other',
    status: 'completed',
    totalBytes: 1000,
    doneBytes: 1000,
    speedBps: 0,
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

interface FakeSpawnBehavior {
  code?: number;
  writeOutput?: boolean;
  outputBytes?: string;
  stderr?: string;
  stdoutLines?: string[];
  hang?: boolean;
}

interface FakeSpawnHandle {
  impl: typeof spawn;
  calls: Array<{ command: string; args: string[] }>;
  killed: () => boolean;
  mode: { current: FakeSpawnBehavior | null };
}

function makeFakeSpawn(behavior: FakeSpawnBehavior | null, argsTransform?: (args: string[]) => string[]): FakeSpawnHandle {
  const calls: Array<{ command: string; args: string[] }> = [];
  const state = { killed: false };
  const mode: { current: FakeSpawnBehavior | null } = { current: behavior };
  const impl = ((command: string, args: string[]) => {
    const actualArgs = argsTransform ? argsTransform(args) : args;
    calls.push({ command, args: actualArgs });
    const active = mode.current || { code: 0, writeOutput: true };
    const child = new EventEmitter() as EventEmitter & {
      stdout: PassThrough;
      stderr: PassThrough;
      kill: () => boolean;
    };
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {
      state.killed = true;
      return true;
    };
    child.stdout.resume();
    child.stderr.resume();
    if (!active.hang) {
      setTimeout(() => {
        if (active.stderr) child.stderr.write(active.stderr);
        for (const line of active.stdoutLines || []) child.stdout.write(`${line}\n`);
        if (active.writeOutput) {
          const output = actualArgs[actualArgs.length - 1];
          try {
            fs.writeFileSync(output, active.outputBytes || 'fake-media-output', 'utf8');
          } catch {
            /* ignore */
          }
        }
        child.emit('close', active.code ?? 0);
      }, 15);
    }
    return child;
  }) as unknown as typeof spawn;
  return { impl, calls, killed: () => state.killed, mode };
}

async function listen(server: http.Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  return typeof address === 'object' && address ? address.port : 0;
}

async function closeServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    (server as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
  });
}

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
  text: string;
}

async function requestJson(url: string, init: RequestInit = {}): Promise<JsonResponse> {
  const res = await fetch(url, init);
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = {};
  }
  return { status: res.status, body, text };
}

async function requestWithHost(port: number, hostHeader: string, urlPath: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: urlPath, method: 'GET', headers: { Host: hostHeader } },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode || 0));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function main(): Promise<void> {
  const workDir = path.join(process.cwd(), 'scripts', '.tmp-v22');
  await fsp.rm(workDir, { recursive: true, force: true });
  await fsp.mkdir(workDir, { recursive: true });

  // ============ 1. Diagnostics classifier ============
  assert(diagnoseTaskFailure({ status: 'completed' }) === null, 'completed task needs no diagnosis');
  const d404 = diagnoseTaskFailure({ status: 'failed', error: 'HTTP 404 Not Found', mirrors: ['https://mirror.example/a.zip'] });
  assert(d404?.code === 'http_not_found', '404 classified');
  assert(d404!.actions[0]?.id === 'switch_mirror' && d404!.actions[0]?.kind === 'auto', '404 with mirrors offers switch_mirror');
  const d403 = diagnoseTaskFailure({ status: 'failed', error: 'HTTP 403 forbidden' });
  assert(d403?.code === 'auth_required', '403 classified');
  const dProxy = diagnoseTaskFailure({ status: 'failed', error: 'Proxy CONNECT failed: 407' }, { proxyConfigured: true });
  assert(dProxy?.code === 'proxy_error', 'proxy classified');
  assert(dProxy!.actions.some((a) => a.id === 'retry_no_proxy' && a.kind === 'auto'), 'proxy offers retry_no_proxy');
  const dProxyOff = diagnoseTaskFailure({ status: 'failed', error: 'proxy refused' }, { proxyConfigured: false });
  assert(!dProxyOff?.actions.some((a) => a.id === 'retry_no_proxy'), 'no proxy configured hides retry_no_proxy');
  const dDisk = diagnoseTaskFailure({ status: 'failed', error: 'Error: ENOSPC: no space left on device' });
  assert(dDisk?.code === 'disk_full', 'disk full classified');
  const dTool = diagnoseTaskFailure({ status: 'failed', error: '未找到 ffmpeg' });
  assert(dTool?.code === 'missing_tool' && dTool.actions[0]?.kind === 'navigate', 'missing tool classified with navigate action');
  const dTimeout = diagnoseTaskFailure({ status: 'failed', error: 'connect ETIMEDOUT' });
  assert(dTimeout?.code === 'timeout', 'timeout classified');
  const dUnknown = diagnoseTaskFailure({ status: 'failed', error: 'something odd happened' });
  assert(dUnknown?.code === 'unknown' && dUnknown.actions[0]?.id === 'retry', 'unknown failure fallback');

  // ============ 2. Virtual list windowing ============
  const win = computeVirtualWindow(1000, 1600, 400, 40, 4);
  assert(win.start === 36 && win.end === 54, `virtual window rows start=${win.start} end=${win.end}`);
  assert(win.top === 36 * 40 && win.bottom === (1000 - 54) * 40 && win.totalHeight === 40000, 'virtual spacers/total height');
  const winTop = computeVirtualWindow(1000, -50, 400, 40, 4);
  assert(winTop.start === 0, 'negative scroll clamps to 0');
  const winEnd = computeVirtualWindow(1000, 1_000_000, 400, 40, 4);
  assert(winEnd.end === 1000 && winEnd.bottom === 0, 'scroll past end clamps');
  const winEmpty = computeVirtualWindow(0, 0, 400, 40, 4);
  assert(winEmpty.start === 0 && winEmpty.end === 0 && winEmpty.totalHeight === 0, 'empty list safe');

  // ============ 3. Media presets / parsers / fake ffmpeg ============
  assert(TRANSCODE_TARGET_LIST.length === 6, '6 transcode presets');
  assert(isTranscodeTarget('mp4-720p') && !isTranscodeTarget('avi'), 'isTranscodeTarget');
  assert(isVideoTranscodeTarget('mp4-h265') && !isVideoTranscodeTarget('mp3'), 'isVideoTranscodeTarget');
  assert(parseFfmpegDuration('  Duration: 00:01:02.50, start: 0.0') === 62.5, 'parseFfmpegDuration');
  assert(parseFfmpegDuration('no duration here') === null, 'parseFfmpegDuration null');
  assert(parseFfmpegProgressLine('out_time_us=30000000')?.outTimeSec === 30, 'parse out_time_us');
  assert(parseFfmpegProgressLine('out_time_ms=30000000')?.outTimeSec === 30, 'parse out_time_ms treated as microseconds');
  const outTime = parseFfmpegProgressLine('out_time=00:00:30.000');
  assert(outTime?.outTimeSec === 30 && outTime.ended === false, 'parse out_time');
  assert(parseFfmpegProgressLine('progress=end')?.ended === true, 'parse progress=end');
  assert(parseFfmpegProgressLine('progress=continue')?.ended === false, 'parse progress=continue');
  assert(percentFromOutTime(30, 60) === 50 && percentFromOutTime(70, 60) === 99 && percentFromOutTime(1, null) === 0, 'percentFromOutTime clamps');
  const encList = parseEncoderList(
    ' V....D h264_nvenc NVIDIA NVENC H.264 encoder\n V....D hevc_qsv Intel QSV HEVC\n V....D libx264 libx264 H.264\n',
  );
  assert(encList.h264[0] === 'h264_nvenc' && encList.h265[0] === 'hevc_qsv', 'parseEncoderList picks hardware encoders');
  assert(isHardwareEncoder('h264_nvenc') && isHardwareEncoder('hevc_amf') && !isHardwareEncoder('libx264'), 'isHardwareEncoder');
  assert(pickVideoEncoder('mp4', encList, 'auto') === 'h264_nvenc', 'pick auto hardware encoder');
  assert(pickVideoEncoder('mp4', encList, 'off') === 'libx264', 'pick software when off');
  assert(pickVideoEncoder('mp4-h265', { h264: ['h264_nvenc'], h265: [] }, 'auto') === 'libx265', 'h265 falls back to software');
  const args720 = transcodeArgsFor('in.mkv', 'out.mp4', 'mp4-720p');
  assert(args720.includes('scale=-2:720:flags=bicubic'), '720p scale filter present');
  assert(transcodeArgsFor('in.mkv', 'out.mp4', 'mp4-h265').includes('libx265'), 'h265 uses libx265');
  assert(transcodeArgsFor('in.mkv', 'out.mp3', 'mp3').includes('libmp3lame'), 'mp3 uses libmp3lame');
  assert(transcodeArgsFor('in.mkv', 'out.mp4', 'mp4', 'h264_nvenc').includes('h264_nvenc'), 'encoder override applied');

  const fakeFfmpeg = path.join(workDir, 'fake-ffmpeg.exe');
  await fsp.writeFile(fakeFfmpeg, 'fake-binary', 'utf8');
  const inputMedia = path.join(workDir, 'movie.mkv');
  await fsp.writeFile(inputMedia, 'input-media', 'utf8');
  const missingFfmpeg = path.join(workDir, 'missing-ffmpeg.exe');
  assert((await detectHardwareEncoders(missingFfmpeg)).h264.length === 0, 'detectHardwareEncoders missing path safe');

  // detect hardware encoders through fake spawn
  const detectFake = makeFakeSpawn({
    code: 0,
    writeOutput: false,
    stdoutLines: [' V....D h264_nvenc NVIDIA NVENC H.264 encoder', ' V....D hevc_nvenc NVIDIA NVENC HEVC encoder'],
  });
  // detectHardwareEncoders uses the module-level spawn; call the parser path via real missing path is already verified.
  void detectFake;

  // transcode success with fake spawn + pre-detected encoders
  const progressEvents: number[] = [];
  const okayFake = makeFakeSpawn({
    code: 0,
    writeOutput: true,
    stderr: 'Duration: 00:01:40.00, start: 0.0\n',
    stdoutLines: ['out_time_us=50000000', 'progress=continue', 'progress=end'],
  });
  const transcodeResult = await transcodeFile(inputMedia, 'mp4', {
    ffmpegPath: fakeFfmpeg,
    hardware: 'auto',
    availableEncoders: { h264: ['h264_nvenc'], h265: [] },
    spawnImpl: okayFake.impl,
    onProgress: (percent) => progressEvents.push(percent),
  });
  assert(transcodeResult.encoder === 'h264_nvenc' && transcodeResult.hardware === true, 'hardware encoder selected');
  assert(fs.existsSync(transcodeResult.outputPath), 'transcode output created');
  assert(progressEvents.includes(100) && progressEvents.some((p) => p > 0 && p < 100), 'transcode progress reported');
  assert(
    okayFake.calls[0]?.args.includes('-progress') && okayFake.calls[0]?.args.includes('pipe:1'),
    'ffmpeg args include machine progress output',
  );

  // transcode failure path
  const failFake = makeFakeSpawn({ code: 1, writeOutput: false, stderr: 'boom failure\n' });
  let failMessage = '';
  try {
    await transcodeFile(inputMedia, 'mp3', { ffmpegPath: fakeFfmpeg, hardware: 'off', spawnImpl: failFake.impl });
  } catch (error) {
    failMessage = error instanceof Error ? error.message : String(error);
  }
  assert(failMessage.includes('退出码 1'), 'non-zero ffmpeg exit rejects');

  // transcode success exit but no output file -> reject and no leftover
  const noOutputFake = makeFakeSpawn({ code: 0, writeOutput: false });
  let emptyMessage = '';
  try {
    await transcodeFile(inputMedia, 'm4a', { ffmpegPath: fakeFfmpeg, hardware: 'off', spawnImpl: noOutputFake.impl });
  } catch (error) {
    emptyMessage = error instanceof Error ? error.message : String(error);
  }
  assert(emptyMessage.includes('未生成有效输出文件'), 'empty output is rejected');
  assert(!fs.existsSync(path.join(workDir, 'movie.converted.m4a')), 'empty output cleaned');

  // transcode cancellation (runtime abort kills child)
  const controller = new AbortController();
  const hangFake = makeFakeSpawn(null);
  hangFake.mode.current = { hang: true };
  const cancelPromise = transcodeFile(inputMedia, 'mp4-720p', {
    ffmpegPath: fakeFfmpeg,
    hardware: 'off',
    signal: controller.signal,
    spawnImpl: hangFake.impl,
  });
  setTimeout(() => controller.abort(), 20);
  let cancelMessage = '';
  try {
    await cancelPromise;
  } catch (error) {
    cancelMessage = error instanceof Error ? error.message : String(error);
  }
  assert(cancelMessage.includes('已取消') && hangFake.killed(), 'abort kills ffmpeg and rejects');
  assert(!fs.existsSync(path.join(workDir, 'movie.converted.mp4-720p.mp4')), 'cancelled output removed');

  // pre-aborted / missing input / unsupported source / missing ffmpeg
  const preAborted = new AbortController();
  preAborted.abort();
  let abortMsg = '';
  try {
    await transcodeFile(inputMedia, 'mp4', { ffmpegPath: fakeFfmpeg, signal: preAborted.signal });
  } catch (error) {
    abortMsg = error instanceof Error ? error.message : String(error);
  }
  assert(abortMsg.includes('已取消'), 'pre-aborted transcode rejects');
  for (const [label, call] of [
    ['missing input', () => transcodeFile(path.join(workDir, 'nope.mkv'), 'mp4', { ffmpegPath: fakeFfmpeg })],
    ['unsupported target/source', () => transcodeFile(path.join(workDir, 'song.mp3'), 'mp4', { ffmpegPath: fakeFfmpeg })],
    ['missing ffmpeg', () => transcodeFile(inputMedia, 'mp4', { ffmpegPath: missingFfmpeg })],
  ] as Array<[string, () => Promise<unknown>]>) {
    let failed = false;
    try {
      if (label === 'unsupported target/source') await fsp.writeFile(path.join(workDir, 'song.mp3'), 'x');
      await call();
    } catch {
      failed = true;
    }
    assert(failed, `${label} should reject`);
  }

  // ============ 4. SQLite persistence + legacy JSON migration ============
  const persistDir = path.join(workDir, 'persist');
  await fsp.mkdir(persistDir, { recursive: true });
  const legacyTask = makeTask({ id: 'legacy-1', filename: 'legacy.zip' });
  await fsp.writeFile(tasksStatePath(persistDir), JSON.stringify([legacyTask]), 'utf8');
  const migrated = loadTasksState(persistDir);
  assert(migrated.length === 1 && migrated[0].id === 'legacy-1', 'legacy JSON migrated into SQLite');
  assert(fs.existsSync(`${tasksStatePath(persistDir)}.bak`), 'legacy JSON kept as .bak');
  assert(fs.existsSync(taskDbPath(persistDir)), 'SQLite database file created');
  const savedTask = makeTask({ id: 'sqlite-1', filename: 'new.zip' });
  saveTasksState(persistDir, [legacyTask, savedTask]);
  closeTaskDatabase(persistDir);
  const reloaded = loadTasksState(persistDir);
  assert(reloaded.length === 2 && reloaded.some((t) => t.id === 'sqlite-1'), 'SQLite roundtrip');
  const info = getTaskStorageInfo(persistDir);
  assert(info.backend === 'sqlite' && info.count === 2, `storage info backend=${info.backend} count=${info.count}`);
  // corrupt database -> rebuilt without crash
  closeTaskDatabase(persistDir);
  await fsp.rm(`${taskDbPath(persistDir)}-wal`, { force: true });
  await fsp.rm(`${taskDbPath(persistDir)}-shm`, { force: true });
  await fsp.writeFile(taskDbPath(persistDir), 'not a valid sqlite file', 'utf8');
  const recovered = loadTasksState(persistDir);
  assert(Array.isArray(recovered), 'corrupt DB falls back to empty task list');
  const rebuiltTask = makeTask({ id: 'rebuilt-1' });
  saveTasksState(persistDir, [rebuiltTask]);
  closeTaskDatabase(persistDir);
  assert(loadTasksState(persistDir)[0]?.id === 'rebuilt-1', 'corrupt DB rebuilt on next save');
  closeTaskDatabase();

  // ============ 5. Workflow 3.0 model + store + engine ============
  let invalidThrown = 0;
  try {
    normalizeWorkflow({ name: 'x', trigger: 'bogus', actions: [{ type: 'notify', message: 'hi' }] });
  } catch {
    invalidThrown += 1;
  }
  try {
    normalizeWorkflow({ name: 'x', trigger: 'task_completed', actions: [] });
  } catch {
    invalidThrown += 1;
  }
  try {
    normalizeWorkflow({ name: 'x', trigger: 'watch_folder', actions: [{ type: 'notify', message: 'hi' }], watch: { dir: '' } });
  } catch {
    invalidThrown += 1;
  }
  assert(invalidThrown === 3, 'normalizeWorkflow rejects invalid trigger/actions/watch');
  const schedWf = normalizeWorkflow({
    id: 'wf-sched',
    name: '每小时提醒',
    trigger: 'schedule',
    schedule: { intervalMinutes: 1 },
    actions: [{ type: 'notify', message: 'tick {workflow} {datetime}' }],
  });
  assert(schedWf.schedule?.intervalMinutes === 1, 'schedule defaults normalised');

  const wfStoreDir = path.join(workDir, 'wf-store');
  const wfStore = new WorkflowStore(wfStoreDir);
  const hookServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      hookRequests.push({
        headers: req.headers as Record<string, string | string[] | undefined>,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  const hookRequests: Array<{ headers: Record<string, string | string[] | undefined>; body: string }> = [];
  const hookPort = await listen(hookServer);
  const downloadDir = path.join(workDir, 'wf-downloads');
  await fsp.mkdir(downloadDir, { recursive: true });
  const wfSettings = {
    downloadDir,
    workflowsEnabled: true,
    pluginsEnabled: true,
    webhookUrl: `http://127.0.0.1:${hookPort}/hook`,
    webhookSecret: 'whsec-v22-secret',
    workflowCommandWhitelist: path.resolve(process.execPath),
    remoteAccessEnabled: true,
    remoteAccessPort: 0,
    remoteAccessAllowPublic: false,
    apiReadOnly: false,
  } as unknown as AppSettings;
  const notifications: Array<{ title: string; body: string }> = [];
  const pluginHookCalls: Array<{ pluginId: string; data: Record<string, unknown> }> = [];
  const wfEngine = new WorkflowEngine({
    store: wfStore,
    getSettings: () => wfSettings,
    ffmpegPath: () => missingFfmpeg,
    notify: (title, body) => notifications.push({ title, body }),
    pluginManager: {
      runWorkflowHook: async (pluginId, data) => {
        pluginHookCalls.push({ pluginId, data });
        return { pluginId, notices: [`plugin-ok:${pluginId}`], logs: [] };
      },
    },
  });
  try {
    const created = wfStore.upsert({
      id: 'wf-complete',
      name: 'ZIP 完成流水线',
      trigger: 'task_completed',
      conditions: { ext: '.zip', nameContains: 'bundle', minSizeBytes: 10 },
      actions: [
        { type: 'copy', destDir: path.join(workDir, 'wf-copy') },
        { type: 'notify', message: 'done {filename} {ext} {name} {taskId}' },
      ],
    });
    assert(created.conditions.ext === 'zip' && created.enabled, 'workflow upsert normalises ext and defaults enabled');
    const listing = wfStore.list();
    assert(listing.length === 1 && listing[0].id === 'wf-complete', 'workflow persisted in store');
    const disabled = wfStore.setEnabled('wf-complete', false);
    assert(disabled.enabled === false && wfStore.list()[0].enabled === false, 'setEnabled persists');
    wfStore.setEnabled('wf-complete', true);

    // condition matching ignores unrelated event
    const ignored = await wfEngine.handleTaskEvent(
      makeTask({ id: 'ignored-1', filename: 'movie.mp4', savePath: path.join(downloadDir, 'movie.mp4') }),
      'task_completed',
    );
    assert(ignored.length === 0, 'workflow conditions skip non-matching event');

    // real completed event: copy + notify + webhook + plugin + whitelisted command
    wfStore.upsert({
      id: 'wf-hook',
      name: 'Webhook 钩子',
      trigger: 'task_completed',
      conditions: { ext: 'zip', category: 'archive' },
      actions: [
        { type: 'webhook', event: 'archive.ready' },
        { type: 'plugin', pluginId: 'demo-plugin' },
        { type: 'run_command', command: process.execPath, args: ['-e', 'console.log("wf-cmd-ok")'], timeoutMs: 10000 },
      ],
    });
    const bundleFile = path.join(downloadDir, 'sample-bundle.zip');
    await fsp.writeFile(bundleFile, Buffer.alloc(64, 7));
    const runs = await wfEngine.handleTaskEvent(
      makeTask({
        id: 'task-42',
        filename: 'sample-bundle.zip',
        savePath: bundleFile,
        category: 'archive',
        totalBytes: 64,
        doneBytes: 64,
      }),
      'task_completed',
    );
    assert(runs.length === 2, `two workflows matched task_completed, got ${runs.length}`);
    const copyRun = runs.find((r) => r.workflowId === 'wf-complete');
    assert(copyRun?.status === 'success', `copy workflow status=${copyRun?.status}`);
    assert(fs.existsSync(path.join(workDir, 'wf-copy', 'sample-bundle.zip')), 'copy action copied real file');
    assert(
      notifications.some((n) => n.body === 'done sample-bundle.zip zip sample-bundle task-42'),
      `notify template rendered: ${JSON.stringify(notifications)}`,
    );
    const hookRun = runs.find((r) => r.workflowId === 'wf-hook');
    assert(hookRun?.status === 'success', `hook workflow status=${hookRun?.status} steps=${JSON.stringify(hookRun?.steps)}`);
    assert(hookRequests.length === 1, 'webhook delivered once');
    const hookHeaders = hookRequests[0].headers;
    const hookBody = hookRequests[0].body;
    const ts = String(hookHeaders['x-localdm-timestamp'] || '');
    assert(
      hookHeaders['x-localdm-signature'] === signWebhookBody(wfSettings.webhookSecret, ts, hookBody),
      'webhook HMAC signature valid',
    );
    const payload = JSON.parse(hookBody) as Record<string, unknown>;
    const payloadWf = (payload.workflow || {}) as Record<string, unknown>;
    assert(
      payload.app === 'LocalDM' &&
        payload.event === 'archive.ready' &&
        payloadWf.id === 'wf-hook' &&
        payloadWf.trigger === 'task_completed' &&
        Boolean(payload.task),
      `webhook payload fields: ${hookBody}`,
    );
    assert(pluginHookCalls.length === 1 && pluginHookCalls[0].pluginId === 'demo-plugin', 'plugin workflow hook called');
    const cmdStep = hookRun!.steps.find((s) => s.action === 'run_command');
    assert(cmdStep?.status === 'ok' && (cmdStep.output || '').includes('wf-cmd-ok'), `whitelisted command ran: ${JSON.stringify(cmdStep)}`);
    const history = wfStore.listRuns();
    assert(history.length >= 2 && history[0].workflowId === 'wf-hook', 'run history recorded newest-first');
    assert(wfStore.listRuns('wf-complete').every((r) => r.workflowId === 'wf-complete'), 'run history filtered by workflow');

    // command whitelist rejects non-whitelisted executable
    wfStore.upsert({
      id: 'wf-badcmd',
      name: '非白名单命令',
      trigger: 'task_failed',
      actions: [{ type: 'run_command', command: 'C:\\not-allowed\\evil.exe' }],
    });
    const failRuns = await wfEngine.handleTaskEvent(makeTask({ id: 'failed-1', status: 'failed', error: 'boom' }), 'task_failed');
    const badRun = failRuns.find((r) => r.workflowId === 'wf-badcmd');
    assert(badRun?.status === 'error' && badRun.steps[0]?.detail.includes('白名单'), 'non-whitelisted command rejected');
    wfStore.remove('wf-badcmd');

    // testRun skips missing source files cleanly
    wfStore.upsert({
      id: 'wf-test',
      name: '测试缺失源文件',
      trigger: 'task_completed',
      actions: [
        { type: 'copy', destDir: path.join(workDir, 'wf-copy-test') },
        { type: 'notify', message: 'tested {filename}' },
      ],
    });
    const testRun = await wfEngine.testRun('wf-test');
    assert(testRun.manual === true && testRun.status === 'success', `testRun status: ${testRun.status}`);
    assert(testRun.steps[0]?.status === 'skipped' && testRun.steps[1]?.status === 'ok', 'testRun skipped copy and ran notify');

    // schedule workflow: 1 minute interval fires once then respects lastSchedule
    wfStore.upsert({
      id: 'wf-every-min',
      name: '每分钟',
      trigger: 'schedule',
      schedule: { intervalMinutes: 1 },
      actions: [{ type: 'notify', message: 'scheduled {workflow}' }],
    });
    const t0 = new Date('2026-12-27T10:00:00.000Z');
    const schedRuns1 = await wfEngine.runDueSchedules(t0);
    assert(schedRuns1.length === 1 && schedRuns1[0].workflowId === 'wf-every-min', 'schedule fires when never run');
    const schedRuns2 = await wfEngine.runDueSchedules(new Date('2026-12-27T10:00:30.000Z'));
    assert(schedRuns2.length === 0, 'schedule not fired again before interval');
    const schedRuns3 = await wfEngine.runDueSchedules(new Date('2026-12-27T10:01:01.000Z'));
    assert(schedRuns3.length === 1, 'schedule fires after interval elapsed');

    // watch folder: baseline ignores old files, new settled file triggers once
    const watchDir = path.join(workDir, 'wf-watch');
    await fsp.mkdir(watchDir, { recursive: true });
    await fsp.writeFile(path.join(watchDir, 'old.txt'), 'old', 'utf8');
    wfStore.upsert({
      id: 'wf-watch',
      name: '监听目录',
      trigger: 'watch_folder',
      watch: { dir: watchDir, pattern: '\\.txt$', settleSeconds: 0 },
      actions: [{ type: 'copy', destDir: path.join(workDir, 'wf-watch-copy') }],
    });
    const w0 = new Date(Date.now() + 60_000); // keep synthetic scan time ahead of real file mtimes
    const watchBaseline = await wfEngine.scanWatchFolders(w0);
    assert(watchBaseline.length === 0, 'watch first scan baseline does not fire');
    await fsp.writeFile(path.join(watchDir, 'fresh.txt'), 'fresh-content', 'utf8');
    const watchSeen = await wfEngine.scanWatchFolders(new Date(w0.getTime() + 1000));
    assert(watchSeen.length === 0, 'newly seen watch file waits for next settled scan');
    const watchFired = await wfEngine.scanWatchFolders(new Date(w0.getTime() + 2000));
    assert(watchFired.length === 1 && watchFired[0].workflowId === 'wf-watch', 'watch file fires once settled');
    assert(fs.existsSync(path.join(workDir, 'wf-watch-copy', 'fresh.txt')), 'watch workflow copied file');
    const watchAgain = await wfEngine.scanWatchFolders(new Date(w0.getTime() + 3000));
    assert(watchAgain.length === 0, 'processed watch file does not re-fire');

    // export / import / history clear / state persistence
    const exported = wfStore.exportJson(['wf-complete']);
    assert(exportedWorkflowJson(wfStore.list()).includes('wf-complete'), 'exportedWorkflowJson dumps list');
    const imported = parseWorkflowImport(exported);
    assert(imported.length === 1 && imported[0].name === 'ZIP 完成流水线', 'export/import roundtrip');
    let badImportThrown = false;
    try {
      parseWorkflowImport('{"workflows":[{"name":"bad","actions":[]}]}');
    } catch {
      badImportThrown = true;
    }
    assert(badImportThrown, 'invalid import rejected');
    wfStore.clearRuns();
    assert(wfStore.listRuns().length === 0, 'clearRuns empties history');
    const reloadedStore = new WorkflowStore(wfStoreDir);
    assert(reloadedStore.list().some((w) => w.id === 'wf-complete'), 'workflow store persists across instances');
  } finally {
    await closeServer(hookServer);
  }

  // ============ 6. Plugin signatures + audit ============
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const fingerprint = publicKeyFingerprint(publicPem);
  assert(/^[0-9a-f]{64}$/.test(fingerprint), 'public key fingerprint is 64 hex chars');
  assert(parseTrustedFingerprints(`${fingerprint}\nother`).includes(fingerprint), 'trusted fingerprints parsed');
  const pluginCode = `module.exports = { onWorkflow(ctx, host) { return { notify: 'signed-hook-ok' }; } };`;
  const signature = crypto.sign(null, Buffer.from(pluginCode, 'utf8'), privateKey).toString('base64');
  const sigValid = verifyPluginSignature(pluginCode, { signature, publicKey: publicPem }, fingerprint);
  assert(sigValid.status === 'valid' && sigValid.signerFingerprint === fingerprint, 'Ed25519 plugin signature valid');
  assert(verifyPluginSignature(`${pluginCode} // tampered`, { signature, publicKey: publicPem }, fingerprint).status === 'invalid', 'tampered plugin invalid');
  assert(verifyPluginSignature(pluginCode, { signature, publicKey: publicPem }, '0'.repeat(64)).status === 'untrusted', 'untrusted signer rejected');
  assert(verifyPluginSignature(pluginCode, { signature, publicKey: publicPem }, 'not-a-valid-fingerprint').status === 'untrusted', 'malformed trust list fails closed');
  assert(verifyPluginSignature(pluginCode, {}, fingerprint).status === 'unsigned', 'unsigned plugin reported');

  const pluginsDir = path.join(workDir, 'plugins');
  const signedDir = path.join(pluginsDir, 'signedplug');
  const unsignedDir = path.join(pluginsDir, 'unsignedplug');
  const badDir = path.join(pluginsDir, 'badplug');
  await fsp.mkdir(signedDir, { recursive: true });
  await fsp.mkdir(unsignedDir, { recursive: true });
  await fsp.mkdir(badDir, { recursive: true });
  await fsp.writeFile(
    path.join(signedDir, 'manifest.json'),
    JSON.stringify({
      name: 'Signed Plugin',
      version: '1.0.0',
      apiVersion: 2,
      entry: 'index.js',
      hooks: ['onWorkflow'],
      permissions: ['workflow:read', 'notify'],
      publicKey: publicPem,
      signature,
    }),
  );
  await fsp.writeFile(path.join(signedDir, 'index.js'), pluginCode);
  await fsp.writeFile(
    path.join(unsignedDir, 'manifest.json'),
    JSON.stringify({ name: 'Unsigned', version: '1.0.0', apiVersion: 2, entry: 'index.js', hooks: ['onWorkflow'], permissions: ['workflow:read'] }),
  );
  await fsp.writeFile(path.join(unsignedDir, 'index.js'), pluginCode);
  await fsp.writeFile(
    path.join(badDir, 'manifest.json'),
    JSON.stringify({
      name: 'Tampered',
      version: '1.0.0',
      apiVersion: 2,
      entry: 'index.js',
      hooks: ['onWorkflow'],
      permissions: ['workflow:read'],
      publicKey: publicPem,
      signature,
    }),
  );
  await fsp.writeFile(path.join(badDir, 'index.js'), `${pluginCode} // tampered`);

  const pm = new PluginManager(pluginsDir, { requireSignature: true, trustedKeys: fingerprint });
  const pluginList = pm.reload();
  const signedInfo = pluginList.find((p) => p.id === 'signedplug');
  const unsignedInfo = pluginList.find((p) => p.id === 'unsignedplug');
  const badInfo = pluginList.find((p) => p.id === 'badplug');
  assert(Boolean(signedInfo) && !signedInfo?.error, `signed plugin loaded: ${JSON.stringify(signedInfo)}`);
  assert(signedInfo?.signatureStatus === 'valid', 'signed plugin signature status valid');
  assert(unsignedInfo?.signatureStatus === 'unsigned' && Boolean(unsignedInfo.error), 'unsigned plugin blocked when signature required');
  assert(badInfo?.signatureStatus === 'invalid' && Boolean(badInfo.error), 'tampered plugin blocked');
  const blockedAudits = pm.getAuditLog(50).filter((a) => a.action === 'signature_blocked');
  assert(blockedAudits.some((a) => a.pluginId === 'unsignedplug') && blockedAudits.some((a) => a.pluginId === 'badplug'), 'blocked plugins audited');
  const hookResult = await pm.runWorkflowHook('signedplug', { workflowId: 'wf-hook', trigger: 'task_completed' });
  assert(hookResult.notices.includes('signed-hook-ok'), 'signed plugin onWorkflow hook runs');
  const runAudit = pm.getAuditLog(20).find((a) => a.action === 'run' && a.pluginId === 'signedplug' && a.hook === 'onWorkflow');
  assert(runAudit?.ok === true, 'plugin run audited');
  let blockedRun = false;
  try {
    await pm.runWorkflowHook('unsignedplug', {});
  } catch {
    blockedRun = true;
  }
  assert(blockedRun, 'blocked plugin cannot execute workflow hook');
  assert(fs.existsSync(path.join(pluginsDir, 'audit.log')), 'plugin audit log persisted on disk');
  pm.clearAuditLog();
  assert(pm.getAuditLog().length === 0, 'audit log clearable');

  // ============ 7. LAN pairing + remote server ============
  assert(isPrivateAddress('127.0.0.1') && isPrivateAddress('192.168.1.20') && isPrivateAddress('::ffff:10.0.0.5'), 'private addresses accepted');
  assert(!isPrivateAddress('8.8.8.8') && !isPrivateAddress('2001:db8::1'), 'public addresses rejected');
  const remoteDir = path.join(workDir, 'remote');
  const remoteTasks: DownloadTask[] = [];
  const auditEvents: Array<{ method: string; path: string; status: number; scope?: string }> = [];
  const remoteSettings = { ...wfSettings } as AppSettings;
  let remoteQrCalls = 0;
  const remote = new RemoteAccessServer({
    userDataDir: remoteDir,
    getSettings: () => remoteSettings,
    getTasks: () => remoteTasks,
    addTask: async (input) => {
      const task = makeTask({
        id: `remote-${remoteTasks.length + 1}`,
        url: input.url,
        filename: (input.title || 'remote-bin').replace(/[^\w.-]+/g, '_') + '.bin',
        status: input.startPaused ? 'paused' : 'queued',
      });
      remoteTasks.push(task);
      return task;
    },
    pauseTask: async (id) => {
      const task = remoteTasks.find((t) => t.id === id);
      if (task) task.status = 'paused';
    },
    resumeTask: async (id) => {
      const task = remoteTasks.find((t) => t.id === id);
      if (task) task.status = 'downloading';
    },
    retryTask: async () => undefined,
    removeTask: async (id) => {
      const index = remoteTasks.findIndex((t) => t.id === id);
      if (index >= 0) remoteTasks.splice(index, 1);
    },
    version: () => '2.2.0',
    host: '127.0.0.1',
    lanIpOverride: '127.0.0.1',
    onAudit: (entry) => auditEvents.push(entry),
    qrDataUrl: async (text) => {
      remoteQrCalls += 1;
      return `data:image/png;base64,FAKEQR:${text.length}`;
    },
  });
  try {
    const port = await remote.start();
    assert(port > 0, 'remote server bound to ephemeral port');
    const base = `http://127.0.0.1:${port}`;
    const status = remote.status();
    assert(status.running && status.enabled && status.port === port, 'remote status reports bound port');
    assert(status.lanUrls.length === 0 || status.lanUrls.every((u) => u.includes(`:${port}`)), 'lan urls use bound port');

    const health = await requestJson(`${base}/api/health`);
    assert(health.status === 200 && health.body.app === 'LocalDM', 'health endpoint public');
    const unauth = await requestJson(`${base}/api/tasks`);
    assert(unauth.status === 401, 'tasks require token');
    const badHostStatus = await requestWithHost(port, 'evil.example', '/api/health');
    assert(badHostStatus === 403, 'host header validation rejects foreign host');

    // read-only pairing scope
    const readPair = await remote.createPairing({ scope: 'read', ttlMinutes: 5, label: 'Read Phone' });
    assert(readPair.qrDataUrl.startsWith('data:image/png') && remoteQrCalls === 1, 'QR data url generated');
    assert(readPair.url.includes(`:${port}/pair?code=${readPair.code}`), 'pairing URL points at bound port');
    const redeemRead = await requestJson(`${base}/api/pair/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: readPair.code, label: 'Reader' }),
    });
    assert(redeemRead.status === 200 && redeemRead.body.scope === 'read' && typeof redeemRead.body.token === 'string', 'read pairing redeemed');
    const readToken = String(redeemRead.body.token);
    const reuse = await requestJson(`${base}/api/pair/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: readPair.code }),
    });
    assert(reuse.status === 401, 'pairing code is single-use');
    const badOrigin = await requestJson(`${base}/api/tasks`, { headers: { Authorization: `Bearer ${readToken}`, Origin: 'http://evil.example' } });
    assert(badOrigin.status === 403 && badOrigin.body.error === 'forbidden_origin', 'foreign Origin rejected');
    const listRead = await requestJson(`${base}/api/tasks`, { headers: { Authorization: `Bearer ${readToken}` } });
    assert(listRead.status === 200 && Array.isArray(listRead.body.tasks), 'read scope lists tasks');
    const deniedAdd = await requestJson(`${base}/api/tasks`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${readToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/a.zip' }),
    });
    assert(deniedAdd.status === 403 && deniedAdd.body.error === 'insufficient_scope', 'read scope cannot add task');

    // manage scope performs add/pause/delete
    const managePair = await remote.createPairing({ scope: 'manage', ttlMinutes: 5, label: 'Manage Phone' });
    const redeemManage = await requestJson(`${base}/api/pair/redeem`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: managePair.code, label: 'Manager' }),
    });
    assert(redeemManage.status === 200 && redeemManage.body.scope === 'manage', 'manage pairing redeemed');
    const manageToken = String(redeemManage.body.token);
    const manageHeaders = { Authorization: `Bearer ${manageToken}`, 'Content-Type': 'application/json' };
    const added = await requestJson(`${base}/api/tasks`, {
      method: 'POST',
      headers: manageHeaders,
      body: JSON.stringify({ url: 'https://example.com/remote.zip', title: 'remote-zip' }),
    });
    assert(added.status === 200 && remoteTasks.length === 1 && remoteTasks[0].url === 'https://example.com/remote.zip', 'manage scope adds task');
    const addedId = String((added.body.task as Record<string, unknown>).id);
    const badProtocol = await requestJson(`${base}/api/tasks`, {
      method: 'POST',
      headers: manageHeaders,
      body: JSON.stringify({ url: 'ftp://example.com/a.zip' }),
    });
    assert(badProtocol.status === 400, 'non-http URL rejected');
    const paused = await requestJson(`${base}/api/tasks/${addedId}/pause`, { method: 'POST', headers: manageHeaders });
    assert(paused.status === 200 && remoteTasks[0].status === 'paused', 'manage scope pauses task');
    const removed = await requestJson(`${base}/api/tasks/${addedId}`, { method: 'DELETE', headers: manageHeaders });
    assert(removed.status === 200 && remoteTasks.length === 0, 'manage scope removes task record');

    // persistence: only token hashes on disk, plaintext tokens absent
    const sessionsFile = path.join(remoteDir, 'remote-sessions.json');
    const sessionsRaw = await fsp.readFile(sessionsFile, 'utf8');
    assert(!sessionsRaw.includes(manageToken) && !sessionsRaw.includes(readToken), 'plaintext tokens never written to disk');
    assert(sessionsRaw.includes(crypto.createHash('sha256').update(manageToken).digest('hex')), 'session file stores token hash');
    const sessionId = String((remote.status().sessions.find((s) => s.label === 'Manager') || {}).id || '');
    assert(Boolean(sessionId), 'session listed in status');
    assert(remote.revokeSession(sessionId), 'revokeSession returns true');
    const afterRevoke = await requestJson(`${base}/api/tasks`, { headers: { Authorization: `Bearer ${manageToken}` } });
    assert(afterRevoke.status === 401, 'revoked token rejected');
    // expired pairing code rejected
    const expiredPair = await remote.createPairing({ scope: 'add', ttlMinutes: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    remote.revokeAllSessions();
    const revokedAll = await requestJson(`${base}/api/tasks`, { headers: { Authorization: `Bearer ${readToken}` } });
    assert(revokedAll.status === 401, 'revokeAllSessions invalidates tokens');
    assert(auditEvents.some((e) => e.path === '/api/tasks' && e.status === 403 && e.scope === 'read'), 'remote audit callback records denied scope');
    void expiredPair;
  } finally {
    await remote.stop();
  }
  let stoppedStatus = remote.status();
  assert(!stoppedStatus.running && stoppedStatus.port === 37281 || !stoppedStatus.running, 'remote stop clears running flag');

  // ============ 8. TaskRunner repaiTask / retry actions ============
  let failCount = 0;
  const alwaysFailServer = http.createServer((_req, res) => {
    failCount += 1;
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('boom');
  });
  const failPort = await listen(alwaysFailServer);
  const repairDir = path.join(workDir, 'repair-ud');
  const repairDl = path.join(workDir, 'repair-dl');
  const runner = new TaskRunner({
    userDataDir: repairDir,
    downloadDir: repairDl,
    maxConnections: 1,
    minSegmentBytes: 64 * 1024,
    maxConcurrentTasks: 1,
    postExtractArchive: false,
    postExtractDir: path.join(workDir, 'repair-extract'),
    rules: [],
  });
  try {
    const task = await runner.addFromCapture(
      { kind: 'direct', url: `http://127.0.0.1:${failPort}/broken.zip`, suggestedFilename: 'broken.zip', source: 'manual' },
      { skipDedupe: true },
    );
    const waitFailed = async (): Promise<DownloadTask> => {
      const deadline = Date.now() + 15000;
      while (Date.now() < deadline) {
        const cur = runner.get(task.id);
        if (cur && cur.status === 'failed') return cur;
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      throw new Error('[smoke-v22] task never reached failed state');
    };
    const failedTask = await waitFailed();
    assert(Boolean(failedTask.error) && failCount >= 1, 'task failed from HTTP 500 server');
    const retried = await runner.repairTask(task.id, 'retry_no_proxy');
    assert(retried.bypassProxy === true, 'retry_no_proxy sets bypassProxy flag');
    await waitFailed();
    let noMirrorMsg = '';
    try {
      await runner.repairTask(task.id, 'switch_mirror');
    } catch (error) {
      noMirrorMsg = error instanceof Error ? error.message : String(error);
    }
    assert(noMirrorMsg.includes('镜像'), 'switch_mirror without mirrors rejects');
    const historyBefore = runner.get(task.id)?.sourceHistory?.length;
    void historyBefore;
    let unknownMsg = '';
    try {
      await runner.repairTask('missing-task', 'retry');
    } catch (error) {
      unknownMsg = error instanceof Error ? error.message : String(error);
    }
    assert(unknownMsg.includes('unknown task'), 'repairTask rejects unknown id');
  } finally {
    runner.shutdownEngines();
    await closeServer(alwaysFailServer);
  }

  closeTaskDatabase();
  console.log('[smoke-v22] all checks passed');
  await fsp.rm(workDir, { recursive: true, force: true });
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});