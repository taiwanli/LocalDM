import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { TaskRunner } from '../electron/engine/taskRunner';
import {
  assertEnoughDiskSpace,
  isAllTasksSettledForPower,
  moveFileToDir,
  normalizeSha256,
  sha256File,
} from '../electron/engine/postComplete';
import { buildAfterAllCommand, isValidAfterAllAction } from '../electron/systemActions';
import { startRangeServer, ensurePayload } from './local-test-server';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`[smoke-postcomplete] ${message}`);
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
  const expectedSha = crypto.createHash('sha256').update(payload).digest('hex');
  const workDir = path.join(process.cwd(), 'scripts', '.tmp-postcomplete');
  await fsp.rm(workDir, { recursive: true, force: true });
  await fsp.mkdir(workDir, { recursive: true });

  // --- normalizeSha256 ---
  assert(normalizeSha256(expectedSha) === expectedSha, 'normalize valid');
  assert(normalizeSha256(` ${expectedSha.toUpperCase()} `) === expectedSha, 'normalize trims + lowercases');
  assert(normalizeSha256('abc') === undefined, 'normalize rejects short');
  assert(normalizeSha256('z'.repeat(64)) === undefined, 'normalize rejects non-hex');

  // --- sha256File ---
  const smallPath = path.join(workDir, 'small.bin');
  const smallBuf = payload.subarray(0, 4096);
  await fsp.writeFile(smallPath, smallBuf);
  const smallHash = await sha256File(smallPath);
  assert(
    smallHash === crypto.createHash('sha256').update(smallBuf).digest('hex'),
    'sha256File matches crypto',
  );

  // --- disk space preflight ---
  await assertEnoughDiskSpace(path.join(workDir, 'ok.bin'), 1024);
  let diskError = '';
  try {
    await assertEnoughDiskSpace(path.join(workDir, 'huge.bin'), 1e18);
  } catch (error) {
    diskError = error instanceof Error ? error.message : String(error);
  }
  assert(/^\[DiskSpace\] 磁盘空间不足/.test(diskError), `disk error=${diskError}`);

  // --- moveFileToDir ---
  const archiveDir = path.join(workDir, 'archive');
  const src1 = path.join(workDir, 'report.txt');
  await fsp.writeFile(src1, 'first');
  const dest1 = await moveFileToDir(src1, archiveDir, 'report.txt');
  assert(dest1 === path.join(archiveDir, 'report.txt'), `dest1=${dest1}`);
  assert(fs.existsSync(dest1) && !fs.existsSync(src1), 'source moved');
  const src2 = path.join(workDir, 'report.txt');
  await fsp.writeFile(src2, 'second');
  const dest2 = await moveFileToDir(src2, archiveDir, 'report.txt');
  assert(dest2 !== dest1, 'duplicate name gets suffix');
  assert((await fsp.readFile(dest1, 'utf8')) === 'first', 'existing archive not overwritten');
  assert((await fsp.readFile(dest2, 'utf8')) === 'second', 'new archive content');
  const same = await moveFileToDir(dest1, archiveDir, 'report.txt');
  assert(same === dest1, 'same directory returns source');

  // --- all-settled policy ---
  assert(isAllTasksSettledForPower([{ status: 'completed' }, { status: 'cancelled' }]), 'completed+cancelled settled');
  assert(!isAllTasksSettledForPower([{ status: 'completed' }, { status: 'paused' }]), 'paused blocks power action');
  assert(!isAllTasksSettledForPower([{ status: 'completed' }, { status: 'downloading' }]), 'active blocks');
  assert(!isAllTasksSettledForPower([{ status: 'completed' }, { status: 'failed' }]), 'failed blocks');
  assert(!isAllTasksSettledForPower([{ status: 'cancelled' }]), 'nothing completed');
  assert(!isAllTasksSettledForPower([]), 'empty list');

  // --- system action command builder ---
  assert(buildAfterAllCommand('none', 'win32') === null, 'none no command');
  assert(buildAfterAllCommand('quit', 'win32') === null, 'quit handled by caller');
  const sleepSpec = buildAfterAllCommand('sleep', 'win32');
  assert(
    sleepSpec?.command === 'rundll32.exe' && sleepSpec.args[0] === 'powrprof.dll,SetSuspendState',
    'sleep command',
  );
  const hibernateSpec = buildAfterAllCommand('hibernate', 'win32');
  assert(hibernateSpec?.command === 'shutdown' && hibernateSpec.args.includes('/h'), 'hibernate command');
  const shutdownSpec = buildAfterAllCommand('shutdown', 'win32');
  assert(
    shutdownSpec?.command === 'shutdown' &&
      shutdownSpec.args.includes('/s') &&
      shutdownSpec.args.includes('60'),
    'shutdown command with 60s delay',
  );
  assert(buildAfterAllCommand('shutdown', 'linux') === null, 'non-Windows unsupported');
  assert(isValidAfterAllAction('sleep') && !isValidAfterAllAction('format'), 'action validation');

  // --- TaskRunner integration: checksum + archive + settle hook ordering ---
  const server = await startRangeServer(payload, 18792);
  // Server advertising a ~1 PB file so the disk-space preflight must reject before writing.
  const HUGE_TOTAL = 999_999_999_999_999;
  const hugeServer = http.createServer((req, res) => {
    const range = String(req.headers.range || '');
    if (range) {
      res.writeHead(206, {
        'Content-Range': `bytes 0-0/${HUGE_TOTAL}`,
        'Content-Length': '1',
        'Accept-Ranges': 'bytes',
        ETag: '"huge"',
        'Content-Type': 'application/octet-stream',
      });
      res.end(Buffer.from([0]));
      return;
    }
    res.writeHead(200, {
      'Content-Length': String(HUGE_TOTAL),
      'Accept-Ranges': 'bytes',
      ETag: '"huge"',
      'Content-Type': 'application/octet-stream',
    });
    res.end();
  });
  await new Promise<void>((resolve) => hugeServer.listen(18793, '127.0.0.1', () => resolve()));
  try {
    const hookLog: Array<{ id: string; savePath: string; sha256?: string; checksumStatus?: string }> = [];
    const runnerArchive = path.join(workDir, 'runner-archive');
    const runner = new TaskRunner({
      userDataDir: path.join(workDir, 'ud'),
      downloadDir: path.join(workDir, 'dl'),
      maxConnections: 2,
      minSegmentBytes: 256 * 1024,
      maxConcurrentTasks: 2,
      globalSpeedLimitBps: 0,
      archiveOnComplete: true,
      archiveDir: runnerArchive,
      onTaskStatusSettled: (task) => {
        hookLog.push({
          id: task.id,
          savePath: task.savePath,
          sha256: task.sha256,
          checksumStatus: task.checksumStatus,
        });
      },
    });

    const t1 = await runner.addFromCapture({
      kind: 'direct',
      url: 'http://127.0.0.1:18792/file',
      expectedSha256: expectedSha,
      priority: 0,
    });
    assert(t1.priority === 0, `priority persisted at create got=${t1.priority}`);
    assert(t1.expectedSha256 === expectedSha, 'expectedSha256 stored at create');
    await waitFor(() => hookLog.some((entry) => entry.id === t1.id), 20000, 't1 settle hook');
    const done1 = runner.get(t1.id)!;
    assert(done1.status === 'completed', `t1 status=${done1.status}`);
    assert(done1.sha256 === expectedSha, 't1 sha256 computed');
    assert(done1.checksumStatus === 'passed', `t1 checksumStatus=${done1.checksumStatus}`);
    assert(
      done1.savePath.startsWith(runnerArchive) && fs.existsSync(done1.savePath),
      `t1 archived path=${done1.savePath}`,
    );
    const hook1 = hookLog.find((entry) => entry.id === t1.id);
    assert(hook1?.savePath === done1.savePath, 'hook sees archived path');
    assert(hook1?.sha256 === expectedSha && hook1?.checksumStatus === 'passed', 'hook sees checksum result');
    const persisted = JSON.parse(
      await fsp.readFile(path.join(workDir, 'ud', 'tasks-state.json'), 'utf8'),
    ) as Array<{ id: string; sha256?: string; savePath: string }>;
    assert(
      persisted.some((task) => task.id === t1.id && task.sha256 === expectedSha && task.savePath === done1.savePath),
      'checksum + archive persisted to tasks-state.json',
    );

    // Mismatched expected hash is flagged without deleting the file.
    const t2 = await runner.addFromCapture({
      kind: 'direct',
      url: 'http://127.0.0.1:18792/file?mismatch=1',
      expectedSha256: '0'.repeat(64),
    });
    await waitFor(() => hookLog.some((entry) => entry.id === t2.id), 20000, 't2 settle hook');
    const done2 = runner.get(t2.id)!;
    assert(done2.status === 'completed', `t2 status=${done2.status}`);
    assert(done2.sha256 === expectedSha, 't2 sha256 computed');
    assert(done2.checksumStatus === 'mismatch', `t2 checksumStatus=${done2.checksumStatus}`);
    assert(fs.existsSync(done2.savePath), 'mismatch keeps file');

    // --- priority ordering: high priority starts before low priority ---
    const order: string[] = [];
    const runner2 = new TaskRunner({
      userDataDir: path.join(workDir, 'ud2'),
      downloadDir: path.join(workDir, 'dl2'),
      maxConnections: 1,
      minSegmentBytes: 256 * 1024,
      maxConcurrentTasks: 1,
      globalSpeedLimitBps: 0,
      onTaskStatusSettled: (task) => {
        if (task.status === 'completed') order.push(task.id);
      },
    });
    const low = await runner2.addFromCapture(
      { kind: 'direct', url: 'http://127.0.0.1:18792/low', startPaused: true, priority: 2 },
      { skipDedupe: true },
    );
    const high = await runner2.addFromCapture(
      { kind: 'direct', url: 'http://127.0.0.1:18792/high', startPaused: true, priority: 0 },
      { skipDedupe: true },
    );
    assert(low.status === 'paused' && high.status === 'paused', 'both created paused');
    await runner2.resumeAll();
    await waitFor(() => order.length === 2, 20000, 'priority tasks completed');
    assert(order[0] === high.id && order[1] === low.id, `priority order got=${order.join(',')}`);
    const prioritised = runner2.setTaskPriority(low.id, 0);
    assert(prioritised.priority === 0, 'setTaskPriority updates task');
    assert(runner2.get(low.id)?.priority === 0, 'setTaskPriority persisted in runner');

    // Disk-space failure surfaces as a clean task failure before any data is written.
    const hugeRunner = new TaskRunner({
      userDataDir: path.join(workDir, 'ud3'),
      downloadDir: path.join(workDir, 'dl3'),
      maxConnections: 2,
      minSegmentBytes: 256 * 1024,
      maxConcurrentTasks: 2,
    });
    let hugeTaskId = '';
    try {
      const huge = await hugeRunner.addFromCapture({
        kind: 'direct',
        url: 'http://127.0.0.1:18793/huge',
      });
      hugeTaskId = huge.id;
      await waitFor(
        () => hugeRunner.get(hugeTaskId)?.status === 'failed',
        10000,
        'disk-space task failed',
      );
      const failedTask = hugeRunner.get(hugeTaskId)!;
      assert(/磁盘空间不足/.test(failedTask.error || ''), `disk error surfaced: ${failedTask.error}`);
    } finally {
      if (hugeTaskId) await hugeRunner.cancel(hugeTaskId).catch(() => undefined);
    }
  } finally {
    server.close();
    hugeServer.close();
  }

  console.log('smoke-postcomplete: OK');
  console.log('  sha256 + normalize ok');
  console.log('  disk-space preflight ok');
  console.log('  archive move + dedupe + same-dir no-op ok');
  console.log('  all-settled policy + system command builder ok');
  console.log('  runner checksum pass/mismatch + archive + hook order ok');
  console.log('  priority ordering + setTaskPriority ok');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});