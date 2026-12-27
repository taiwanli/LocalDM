/**
 * Electron end-to-end smoke test (no external test runner required).
 *
 * Launches the real built app with an isolated userData directory and CDP enabled,
 * then drives the renderer through the DevTools protocol to verify the preload bridge,
 * the new v1.3 IPC surface, and basic UI boot. Requires `npm run build` first.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronExe = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const port = 9333;
const userData = path.join(root, 'scripts', '.tmp-e2e-userdata');

function assert(condition, message) {
  if (!condition) throw new Error(`[e2e] ${message}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForJson(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      /* not ready yet */
    }
    await sleep(300);
  }
  throw new Error(`[e2e] timeout waiting for ${url}`);
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || 'CDP error'));
        else resolve(msg.result);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || 'evaluation failed');
    }
    return res.result?.value;
  }
}

async function main() {
  if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) {
    throw new Error('[e2e] dist/index.html missing; run npm run build first');
  }
  if (!fs.existsSync(path.join(root, 'dist-electron', 'electron', 'main.js'))) {
    throw new Error('[e2e] dist-electron/electron/main.js missing; run npm run build first');
  }
  if (!fs.existsSync(electronExe)) {
    // Electron 44 no longer downloads its runtime in postinstall; fetch it on demand.
    const installer = path.join(root, 'node_modules', 'electron', 'install.js');
    console.log('[e2e] Electron runtime missing, installing with install.js');
    const res = spawnSync(process.execPath, [installer], { cwd: root, stdio: 'inherit' });
    if (res.status !== 0 || !fs.existsSync(electronExe)) {
      throw new Error('[e2e] Electron runtime install failed (run npx install-electron manually)');
    }
  }
  await fsp.rm(userData, { recursive: true, force: true });
  await fsp.mkdir(userData, { recursive: true });
  // Pre-mark onboarding complete so the main window is unobstructed.
  fs.writeFileSync(
    path.join(userData, 'settings.json'),
    JSON.stringify({ onboardingDone: true, downloadDir: path.join(userData, 'downloads') }, null, 2),
    'utf8',
  );

  const child = spawn(
    electronExe,
    ['.', `--remote-debugging-port=${port}`, '--remote-allow-origins=*'],
    {
      cwd: root,
      env: {
        ...process.env,
        LOCALDM_E2E: '1',
        LOCALDM_E2E_USER_DATA: userData,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let logs = '';
  child.stdout.on('data', (d) => (logs += d.toString()));
  child.stderr.on('data', (d) => (logs += d.toString()));
  let ws = null;

  try {
    const targets = await waitForJson(`http://127.0.0.1:${port}/json/list`);
    const page = targets.find((t) => t.type === 'page' && /index\.html|localhost|127\.0\.0\.1/.test(t.url));
    assert(Boolean(page), `renderer page target not found: ${JSON.stringify(targets.map((t) => t.url))}`);
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    const cdp = new Cdp(ws);
    await cdp.send('Runtime.enable');

    // Wait for React to boot and the bridge to answer.
    let boot = null;
    for (let i = 0; i < 40; i += 1) {
      boot = await cdp.eval(`(async () => {
        if (!window.localdm) return null;
        const tasks = await window.localdm.listTasks().catch(() => null);
        return {
          title: document.title,
          hasBridge: true,
          tasksIsArray: Array.isArray(tasks),
          bodyText: (document.body.innerText || '').slice(0, 4000),
        };
      })()`);
      if (boot && boot.tasksIsArray) break;
      await sleep(300);
    }
    assert(boot?.hasBridge, 'preload bridge window.localdm missing');
    assert(boot.tasksIsArray, 'listTasks did not return an array');
    assert(/LocalDM/i.test(boot.title) || /LocalDM/i.test(boot.bodyText), 'renderer UI not rendered');

    // New bridge surface exists.
    const surface = await cdp.eval(`({
      probePlaylist: typeof window.localdm.probePlaylist,
      exportTasks: typeof window.localdm.exportTasks,
      importTasks: typeof window.localdm.importTasks,
      testProxy: typeof window.localdm.testProxy,
      getTraffic: typeof window.localdm.getTraffic,
      listSubscriptions: typeof window.localdm.listSubscriptions,
      saveSubscription: typeof window.localdm.saveSubscription,
      scanDuplicates: typeof window.localdm.scanDuplicates,
      trashDuplicateFiles: typeof window.localdm.trashDuplicateFiles,
      resetApiToken: typeof window.localdm.resetApiToken,
      getApiAudit: typeof window.localdm.getApiAudit,
      onTrafficUpdated: typeof window.localdm.onTrafficUpdated,
      onSubscriptionsUpdated: typeof window.localdm.onSubscriptionsUpdated,
      onUpdateAvailable: typeof window.localdm.onUpdateAvailable,
      checkUpdate: typeof window.localdm.checkUpdate,
      downloadUpdate: typeof window.localdm.downloadUpdate,
    })`);
    for (const [key, type] of Object.entries(surface)) {
      assert(type === 'function', `bridge method ${key} missing (${type})`);
    }

    // Traffic snapshot shape.
    const traffic = await cdp.eval(`window.localdm.getTraffic()`);
    assert(traffic && typeof traffic.totalBytes === 'number' && Array.isArray(traffic.byDay), 'traffic snapshot shape');
    assert(traffic.byDay.length === 7, 'traffic snapshot has 7 day buckets');

    // Subscriptions CRUD through real IPC.
    const feeds = await cdp.eval(`(async () => {
      const saved = await window.localdm.saveSubscription({ url: 'https://example.com/feed.xml', name: 'E2E Feed', intervalMinutes: 60 });
      const listed = await window.localdm.listSubscriptions();
      const removed = await window.localdm.removeSubscription(saved[0].id);
      return { savedCount: saved.length, listedCount: listed.length, removedCount: removed.length };
    })()`);
    assert(feeds.savedCount === 1 && feeds.listedCount === 1 && feeds.removedCount === 0, 'subscription IPC CRUD');

    // Settings persistence for the new fields + realtime bootstrap.
    const settings = await cdp.eval(`(async () => {
      const next = await window.localdm.saveSettings({
        updateChannel: 'prerelease',
        updateAutoCheck: false,
        updateAutoDownload: true,
        mediaSubtitles: true,
        mediaThumbnail: true,
        mediaAudioFormat: 'mp3',
        proxyBypassDomains: 'example.com',
        apiReadOnly: true,
        hotkeyShowWindow: 'Ctrl+Alt+D',
        hotkeyPauseAll: 'Ctrl+Alt+P',
      });
      const boot = await window.localdm.getBootstrap();
      return {
        channel: next.updateChannel,
        autoCheck: next.updateAutoCheck,
        autoDownload: next.updateAutoDownload,
        subtitles: next.mediaSubtitles,
        audio: next.mediaAudioFormat,
        bypass: next.proxyBypassDomains,
        readOnly: next.apiReadOnly,
        hotkey: next.hotkeyShowWindow,
        bootChannel: boot.settings.updateChannel,
      };
    })()`);
    assert(settings.channel === 'prerelease' && settings.bootChannel === 'prerelease', 'update channel persisted');
    assert(settings.autoCheck === false && settings.autoDownload === true, 'update auto flags persisted');
    assert(settings.subtitles === true && settings.audio === 'mp3', 'media defaults persisted');
    assert(settings.bypass === 'example.com' && settings.readOnly === true && settings.hotkey === 'Ctrl+Alt+D', 'proxy/API/hotkey persisted');

    // Local API: health, dynamic token rotation, read-only gate, and audit log.
    const bootInfo = await cdp.eval(`(async () => {
      const boot = await window.localdm.getBootstrap();
      const newToken = await window.localdm.resetApiToken();
      return { port: boot.about.apiPort, oldToken: boot.apiToken, newToken };
    })()`);
    const base = `http://127.0.0.1:${bootInfo.port}`;
    const health = await fetch(`${base}/health`);
    const unauthorized = await fetch(`${base}/tasks`, {
      headers: { Authorization: `Bearer ${bootInfo.oldToken}` },
    });
    const listed = await fetch(`${base}/tasks`, {
      headers: { Authorization: `Bearer ${bootInfo.newToken}` },
    });
    const createBlocked = await fetch(`${base}/tasks`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bootInfo.newToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/e2e.bin' }),
    });
    const blockedBody = await createBlocked.json().catch(() => ({}));
    await sleep(150);
    const audit = await cdp.eval(`window.localdm.getApiAudit()`);
    const apiCheck = {
      oldTokenLen: bootInfo.oldToken.length,
      newTokenLen: bootInfo.newToken.length,
      rotated: bootInfo.oldToken !== bootInfo.newToken,
      healthStatus: health.status,
      unauthorizedStatus: unauthorized.status,
      listedStatus: listed.status,
      blockedStatus: createBlocked.status,
      blockedError: blockedBody.error,
      auditCount: Array.isArray(audit) ? audit.length : -1,
      auditHasBlocked: Array.isArray(audit) && audit.some((e) => e.status === 403),
    };
    assert(apiCheck.rotated && apiCheck.newTokenLen >= 16, 'API token rotated');
    assert(apiCheck.healthStatus === 200, 'API health reachable');
    assert(apiCheck.unauthorizedStatus === 401, 'old token rejected after rotation');
    assert(apiCheck.listedStatus === 200, 'new token accepted');
    assert(apiCheck.blockedStatus === 403 && apiCheck.blockedError === 'read_only', 'read-only blocks POST /tasks');
    assert(apiCheck.auditCount >= 3 && apiCheck.auditHasBlocked, 'API audit log populated');

    // Proxy test IPC returns a structured result even when unreachable (no throw).
    const proxyTest = await cdp.eval(`window.localdm.testProxy('http://127.0.0.1:1')`);
    assert(proxyTest && typeof proxyTest.ok === 'boolean', 'proxy test returns structured result');

    // Duplicate scan IPC works on the fresh hash index.
    const dup = await cdp.eval(`window.localdm.scanDuplicates()`);
    assert(Array.isArray(dup), 'scanDuplicates returns array');

    // UI interactions: open Add dialog and Settings dialog through the real buttons.
    const ui = await cdp.eval(`(async () => {
      const clickByText = (selector, matcher) => {
        const el = [...document.querySelectorAll(selector)].find((node) => node.textContent.trim().includes(matcher));
        if (el) el.click();
        return Boolean(el);
      };
      const openedAdd = clickByText('button', '添加');
      await new Promise((r) => setTimeout(r, 250));
      const hasAddDialog = [...document.querySelectorAll('[role="dialog"]')].some((d) => d.textContent.includes('添加下载'));
      const cancel = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === '取消');
      if (cancel) cancel.click();
      await new Promise((r) => setTimeout(r, 150));
      const openedSettings = clickByText('button', '设置');
      await new Promise((r) => setTimeout(r, 300));
      const settingsText = document.querySelector('[role="dialog"]')?.textContent || '';
      const closeBtn = [...document.querySelectorAll('[role="dialog"] .head button, [role="dialog"] button')].find((b) => b.textContent.trim() === '×');
      if (closeBtn) closeBtn.click();
      return { openedAdd, hasAddDialog, openedSettings, hasUpdateSection: settingsText.includes('更新') && settingsText.includes('通道') };
    })()`);
    assert(ui.openedAdd && ui.hasAddDialog, 'Add dialog opens from toolbar');
    assert(ui.openedSettings, 'Settings dialog opens from toolbar');
    assert(ui.hasUpdateSection, 'Settings general panel shows update channel section');

    // Screenshot for visual record.
    await cdp.send('Page.enable');
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const shotPath = path.join(root, '..', 'e2e-v13-main.png');
    fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
    console.log(`[e2e] screenshot: ${shotPath}`);
    console.log('e2e-v13: OK');
  } catch (error) {
    console.error(logs.slice(-4000));
    throw error;
  } finally {
    try {
      ws?.close();
    } catch {
      /* ignore */
    }
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGKILL');
    }
    await sleep(800);
    await fsp.rm(userData, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});