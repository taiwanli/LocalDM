const statusEl = document.getElementById('status');
const portEl = document.getElementById('port');
const tokenEl = document.getElementById('token');
const minSizeEl = document.getElementById('minSize');
const sniffEnabledEl = document.getElementById('sniffEnabled');
const takeoverEnabledEl = document.getElementById('takeoverEnabled');
const systemTakeoverEl = document.getElementById('systemTakeover');
const listEl = document.getElementById('list');
const typeFilterEl = document.getElementById('typeFilter');
const selectAllEl = document.getElementById('selectAll');
const sendSelectedEl = document.getElementById('sendSelected');

/** @type {Array<{url:string, filename?:string, source?:string, title?:string}>} */
let currentResources = [];
/** @type {Set<string>} */
const checkedUrls = new Set();

const VIDEO_RE = /\.(mp4|webm|mkv|mov|m3u8|mpd|flv|avi)(\?|$)/i;
const AUDIO_RE = /\.(mp3|m4a|aac|flac|wav|ogg|opus)(\?|$)/i;

function resourceCategory(item) {
  const url = String(item.url || '');
  if (VIDEO_RE.test(url)) return 'video';
  if (AUDIO_RE.test(url)) return 'audio';
  return 'other';
}

function visibleResources() {
  const filter = typeFilterEl ? typeFilterEl.value : 'all';
  if (filter === 'all') return currentResources;
  return currentResources.filter((item) => resourceCategory(item) === filter);
}

async function loadSettings() {
  const data = await chrome.storage.local.get({
    apiPort: 37280,
    sniffEnabled: true,
    takeoverEnabled: false,
    systemTakeover: false,
    minMediaKb: 200,
    apiToken: '',
  });
  portEl.value = String(data.apiPort);
  tokenEl.value = data.apiToken || '';
  takeoverEnabledEl.checked = Boolean(data.takeoverEnabled);
  systemTakeoverEl.checked = Boolean(data.systemTakeover);
  sniffEnabledEl.checked = Boolean(data.sniffEnabled);
  minSizeEl.value = String(data.minMediaKb);
  return data;
}

async function refreshHealth() {
  let response = null;
  try {
    response = await chrome.runtime.sendMessage({ type: 'localdm:health' });
  } catch {
    response = null;
  }
  if (response && response.ok) {
    statusEl.textContent = `桌面端已连接 · 127.0.0.1:${response.port}`;
    statusEl.classList.add('ok');
    statusEl.classList.remove('bad');
  } else {
    statusEl.textContent = `桌面端未运行（端口 ${portEl.value}）· 可用 localdm:// 冷启动`;
    statusEl.classList.add('bad');
    statusEl.classList.remove('ok');
  }
}

function payloadFor(item, tab) {
  const isMedia = /\.(m3u8|mpd|mp4|mp3|m4a|webm|mkv|mov)(\?|$)/i.test(item.url || '');
  return {
    kind: isMedia ? 'sniffed-media' : 'direct',
    url: item.url,
    pageUrl: tab?.url || item.url,
    title: tab?.title || item.title || '',
    suggestedFilename: item.filename,
    source: 'browser',
  };
}

function formatBytes(value) {
  const n = Number(value || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

function updateSelectionUi() {
  const visible = visibleResources();
  const checkedVisible = visible.filter((item) => checkedUrls.has(item.url)).length;
  if (selectAllEl) {
    selectAllEl.checked = visible.length > 0 && checkedVisible === visible.length;
    selectAllEl.indeterminate = checkedVisible > 0 && checkedVisible < visible.length;
    selectAllEl.disabled = visible.length === 0;
  }
  if (sendSelectedEl) {
    sendSelectedEl.disabled = checkedVisible === 0;
    sendSelectedEl.textContent = `批量送入选中 (${checkedVisible})`;
  }
}

async function refreshResources() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const tabId = tab?.id ?? 0;
  let response = null;
  try {
    response = await chrome.runtime.sendMessage({ type: 'localdm:list-resources', tabId });
  } catch {
    response = null;
  }
  currentResources = (response && response.resources) || [];
  // Drop selections that no longer exist on this page.
  const liveUrls = new Set(currentResources.map((item) => item.url));
  for (const url of [...checkedUrls]) {
    if (!liveUrls.has(url)) checkedUrls.delete(url);
  }
  renderList(tab);
}

function renderList(tab) {
  const resources = visibleResources();
  listEl.innerHTML = '';
  if (!currentResources.length) {
    const empty = document.createElement('div');
    empty.className = 'row';
    empty.textContent = '本页暂无独立媒体。抖音/YouTube 等请用「按当前页面送入」（yt-dlp）。';
    listEl.appendChild(empty);
    updateSelectionUi();
    return;
  }
  if (!resources.length) {
    const empty = document.createElement('div');
    empty.className = 'row';
    empty.textContent = '当前筛选条件下没有资源。';
    listEl.appendChild(empty);
    updateSelectionUi();
    return;
  }
  for (const item of resources) {
    const row = document.createElement('div');
    row.className = 'item';
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'item-check';
    check.checked = checkedUrls.has(item.url);
    check.addEventListener('change', () => {
      if (check.checked) checkedUrls.add(item.url);
      else checkedUrls.delete(item.url);
      updateSelectionUi();
    });
    const url = document.createElement('div');
    url.className = 'url';
    url.title = item.url || '';
    const cat = resourceCategory(item);
    const catLabel = cat === 'video' ? '视频' : cat === 'audio' ? '音频' : '文件';
    const src = item.source ? ` · ${item.source}` : '';
    const size = formatBytes(item.bytes);
    url.textContent = `[${catLabel}] ${(item.filename || item.url || '') + src + (size ? ` · ${size}` : '')}`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '下载';
    btn.addEventListener('click', () => {
      chrome.runtime.sendMessage({
        type: 'localdm:capture',
        payload: payloadFor(item, tab),
      });
    });
    row.appendChild(check);
    row.appendChild(url);
    row.appendChild(btn);
    listEl.appendChild(row);
  }
  updateSelectionUi();
}

if (typeFilterEl) {
  typeFilterEl.addEventListener('change', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    renderList(tab);
  });
}

if (selectAllEl) {
  selectAllEl.addEventListener('change', () => {
    const visible = visibleResources();
    if (selectAllEl.checked) {
      for (const item of visible) checkedUrls.add(item.url);
    } else {
      for (const item of visible) checkedUrls.delete(item.url);
    }
    renderList();
  });
}

if (sendSelectedEl) {
  sendSelectedEl.addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const targets = visibleResources().filter((item) => checkedUrls.has(item.url));
    if (!targets.length) return;
    let sent = 0;
    for (const item of targets) {
      try {
        await chrome.runtime.sendMessage({
          type: 'localdm:capture',
          payload: payloadFor(item, tab),
        });
        sent += 1;
      } catch {
        /* keep sending the rest */
      }
    }
    statusEl.textContent = `已批量送入 ${sent}/${targets.length} 条资源`;
  });
}

document.getElementById('save').addEventListener('click', async () => {
  const systemOn = Boolean(systemTakeoverEl?.checked);
  const port = Math.min(65535, Math.max(1, Math.trunc(Number(portEl.value)) || 37280));
  const minMediaKb = Math.min(1024 * 1024, Math.max(0, Math.trunc(Number(minSizeEl.value)) || 200));
  portEl.value = String(port);
  minSizeEl.value = String(minMediaKb);
  await chrome.storage.local.set({
    apiPort: port,
    sniffEnabled: sniffEnabledEl.checked,
    takeoverEnabled: takeoverEnabledEl.checked,
    systemTakeover: systemOn,
    minMediaKb,
    apiToken: (tokenEl.value || '').trim(),
  });
  // Best-effort: push system takeover flag to desktop settings when token present.
  try {
    const token = (tokenEl.value || '').trim();
    await fetch(`http://127.0.0.1:${port}/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ systemTakeoverEnabled: systemOn }),
    });
  } catch {
    /* desktop may not require token or may be offline */
  }
  await refreshHealth();
});

document.getElementById('refresh').addEventListener('click', () => {
  void refreshResources();
});

document.getElementById('sendPage').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url) return;
  let host = '';
  try {
    host = new URL(tab.url).hostname;
  } catch {
    host = '';
  }
  const platform =
    /(^|\.)(youtube\.com|youtu\.be|twitter\.com|x\.com|reddit\.com|redd\.it|tiktok\.com|vimeo\.com|bilibili\.com|facebook\.com|instagram\.com|twitch\.tv|dailymotion\.com|douyin\.com|iesdouyin\.com|kuaishou\.com|ixigua\.com|zhihu\.com|xiaohongshu\.com|xhslink\.com|weibo\.com|nicovideo\.jp)$/i.test(
      host,
    );
  await chrome.runtime.sendMessage({
    type: 'localdm:capture',
    payload: {
      kind: platform ? 'video-platform' : 'direct',
      url: tab.url,
      pageUrl: tab.url,
      title: tab.title || '',
    },
  });
});

void loadSettings().then(() => Promise.all([refreshHealth(), refreshResources()]));