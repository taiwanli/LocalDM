import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import {
  TOOL_DEFINITIONS,
  downloadFile,
  extractVersion,
  extractZip,
  installTool,
  listTools,
  managedBinDir,
  readToolVersion,
  resolveToolPath,
  settingsKeyForTool,
  toolPathCandidates,
  type ToolDefinition,
} from '../electron/tools/toolManager';
import type { ToolProgress } from '../shared/tools';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`[smoke-tools] ${message}`);
}

async function main(): Promise<void> {
  const workDir = path.join(process.cwd(), 'scripts', '.tmp-tools');
  await fsp.rm(workDir, { recursive: true, force: true });
  await fsp.mkdir(workDir, { recursive: true });

  // --- version parsing ---
  assert(
    extractVersion('ffmpeg version 7.1-full_build Copyright (c)', TOOL_DEFINITIONS.ffmpeg.versionRegex) ===
      '7.1-full_build',
    'ffmpeg version parse',
  );
  assert(
    extractVersion('aria2 version 1.37.0\nCopyright', TOOL_DEFINITIONS.aria2c.versionRegex) === '1.37.0',
    'aria2 version parse',
  );
  assert(
    extractVersion('2025.12.08', TOOL_DEFINITIONS['yt-dlp'].versionRegex) === '2025.12.08',
    'yt-dlp version parse',
  );

  // readToolVersion against the running node binary (always present, prints its version)
  const nodeVersion = await readToolVersion(
    process.execPath,
    ['-v'],
    /^v?(\d+\.\d+\.\d+)/m,
  );
  assert(nodeVersion === process.versions.node, `node version probe got=${nodeVersion}`);

  // --- path resolution ---
  const userDataDir = path.join(workDir, 'userdata');
  const appRoot = path.join(workDir, 'app');
  await fsp.mkdir(appRoot, { recursive: true });
  const binDir = managedBinDir(userDataDir);
  await fsp.mkdir(binDir, { recursive: true });
  await fsp.writeFile(path.join(binDir, 'aria2c.exe'), 'fake');
  const baseOpts = {
    appRoot,
    userDataDir,
    settings: { ytdlpPath: '', ffmpegPath: '', aria2cPath: '' },
  };
  const managed = resolveToolPath('aria2c', baseOpts);
  assert(
    managed.source === 'managed' && managed.path === path.join(binDir, 'aria2c.exe'),
    `managed resolution got=${managed.source}`,
  );
  const missing = resolveToolPath('yt-dlp', baseOpts);
  assert(missing.source === 'missing', `missing resolution got=${missing.source}`);

  await fsp.mkdir(path.join(appRoot, 'resources', 'bin'), { recursive: true });
  await fsp.writeFile(path.join(appRoot, 'resources', 'bin', 'yt-dlp.exe'), 'fake');
  const bundled = resolveToolPath('yt-dlp', baseOpts);
  assert(bundled.source === 'bundled', `bundled resolution got=${bundled.source}`);

  const customPath = path.join(workDir, 'custom-aria2c.exe');
  await fsp.writeFile(customPath, 'x');
  const configuredOpts = {
    ...baseOpts,
    settings: { ...baseOpts.settings, aria2cPath: customPath },
  };
  const configured = resolveToolPath('aria2c', configuredOpts);
  assert(
    configured.source === 'configured' && configured.path === customPath,
    `configured resolution got=${configured.source}`,
  );
  const candidates = toolPathCandidates('aria2c', configuredOpts);
  assert(
    candidates[0] === customPath && candidates[1] === path.join(binDir, 'aria2c.exe'),
    'candidate ordering configured > managed',
  );

  assert(settingsKeyForTool('yt-dlp') === 'ytdlpPath', 'settings key yt-dlp');
  assert(settingsKeyForTool('ffmpeg') === 'ffmpegPath', 'settings key ffmpeg');
  assert(settingsKeyForTool('aria2c') === 'aria2cPath', 'settings key aria2c');

  // --- listTools: missing & corrupt files are reported, not thrown ---
  const list = await listTools(baseOpts);
  const ariaInfo = list.find((item) => item.kind === 'aria2c');
  assert(!!ariaInfo && ariaInfo.exists && !!ariaInfo.error, 'corrupt exe reports exists + error');
  const ytdlpInfo = list.find((item) => item.kind === 'yt-dlp');
  assert(!!ytdlpInfo && ytdlpInfo.source === 'bundled', 'listTools bundled source');

  // --- local HTTP server for download/install ---
  const payload = Buffer.from('hello-tool-downloader-'.repeat(2000));
  const nodeBytes = await fsp.readFile(process.execPath);
  const server = http.createServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'Content-Length': String(payload.length) });
      res.end(payload);
      return;
    }
    if (req.url === '/node') {
      res.writeHead(200, { 'Content-Length': String(nodeBytes.length) });
      res.end(nodeBytes);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(18791, '127.0.0.1', () => resolve()));
  try {
    const dl = path.join(workDir, 'dl.bin');
    let calls = 0;
    let lastPct = 0;
    await downloadFile('http://127.0.0.1:18791/ok', dl, (received, total) => {
      calls += 1;
      lastPct = total > 0 ? Math.floor((received / total) * 100) : 0;
    });
    assert((await fsp.readFile(dl)).equals(payload), 'downloadFile bytes match');
    assert(calls > 0 && lastPct === 100, `progress callbacks calls=${calls} lastPct=${lastPct}`);

    let notFound = false;
    try {
      await downloadFile('http://127.0.0.1:18791/missing', path.join(workDir, '404.bin'));
    } catch {
      notFound = true;
    }
    assert(notFound && !fs.existsSync(path.join(workDir, '404.bin')), '404 fails cleanly');

    // --- zip extraction helper (Windows PowerShell Expand-Archive) ---
    const zipSrc = path.join(workDir, 'zip-src');
    await fsp.mkdir(path.join(zipSrc, 'inner'), { recursive: true });
    await fsp.writeFile(path.join(zipSrc, 'inner', 'ffmpeg.exe'), 'fake-ffmpeg');
    await fsp.writeFile(path.join(zipSrc, 'readme.txt'), 'hi');
    const zipPath = path.join(workDir, 'sample.zip');
    if (process.platform === 'win32') {
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `Compress-Archive -Path '${path.join(zipSrc, '*')}' -DestinationPath '${zipPath}' -Force`,
        ],
        { stdio: 'ignore' },
      );
      const extractDir = path.join(workDir, 'extracted');
      await extractZip(zipPath, extractDir);
      assert(
        fs.existsSync(path.join(extractDir, 'inner', 'ffmpeg.exe')),
        'extractZip restores nested entry',
      );
    }

    // --- installTool: exe download + verify (uses a copy of node.exe as fake yt-dlp) ---
    const installDir = path.join(workDir, 'install');
    const fakeDef: ToolDefinition = {
      kind: 'yt-dlp',
      label: 'fake-yt-dlp',
      exeName: 'fake-ytdlp.exe',
      versionArgs: ['-v'],
      versionRegex: /^v?(\d+\.\d+\.\d+)/m,
      downloads: [{ url: 'http://127.0.0.1:18791/node', archive: 'exe' }],
    };
    const phases: ToolProgress['phase'][] = [];
    const installed = await installTool('yt-dlp', {
      destDir: installDir,
      definition: fakeDef,
      onProgress: (p) => phases.push(p.phase),
    });
    assert(installed.exists && installed.version === process.versions.node, `install version=${installed.version}`);
    assert(fs.existsSync(path.join(installDir, 'fake-ytdlp.exe')), 'installed exe exists');
    assert(phases.includes('download') && phases.includes('verify') && phases.includes('done'), `phases=${phases.join(',')}`);
    const leftovers = (await fsp.readdir(installDir)).filter((name) => name.includes('.tmp'));
    assert(leftovers.length === 0, `no tmp leftovers: ${leftovers.join(',')}`);

    // --- installTool failure path ---
    const badDef: ToolDefinition = {
      kind: 'ffmpeg',
      label: 'bad-ffmpeg',
      exeName: 'bad-ffmpeg.exe',
      versionArgs: ['-version'],
      versionRegex: /never/,
      downloads: [{ url: 'http://127.0.0.1:18791/missing', archive: 'exe' }],
    };
    let installFailed = '';
    const failEvents: ToolProgress[] = [];
    try {
      await installTool('ffmpeg', {
        destDir: path.join(workDir, 'install-bad'),
        definition: badDef,
        onProgress: (p) => failEvents.push(p),
      });
    } catch (error) {
      installFailed = error instanceof Error ? error.message : String(error);
    }
    assert(/安装 bad-ffmpeg 失败/.test(installFailed), `install error=${installFailed}`);
    assert(failEvents.some((p) => p.phase === 'error'), 'error progress emitted');
  } finally {
    server.close();
  }

  console.log('smoke-tools: OK');
  console.log('  version parse + node probe ok');
  console.log('  path resolution configured > managed > bundled ok');
  console.log('  download progress / 404 / zip extract ok');
  console.log('  installTool exe install + failure path ok');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});