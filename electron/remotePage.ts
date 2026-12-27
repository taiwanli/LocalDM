/**
 * Self-contained mobile web page served by the LAN pairing server.
 * No external assets, no eval; all dynamic text is written with textContent.
 */

export const REMOTE_PAGE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="theme-color" content="#0b1220" />
<title>LocalDM 远程</title>
<style>
  :root { color-scheme: dark; --bg:#070c16; --glass:rgba(22,32,52,.72); --line:rgba(255,255,255,.12); --text:#eef4ff; --muted:#94a6c4; --accent:#4f8cff; --ok:#34d399; --warn:#fbbf24; --bad:#f87171; }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body { margin:0; min-height:100vh; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; color:var(--text);
    background: radial-gradient(1200px 600px at 15% -10%, rgba(79,140,255,.32), transparent 60%), radial-gradient(900px 500px at 110% 10%, rgba(52,211,153,.18), transparent 55%), var(--bg); }
  .wrap { max-width: 720px; margin: 0 auto; padding: max(16px, env(safe-area-inset-top)) 14px max(28px, env(safe-area-inset-bottom)); }
  .glass { background: var(--glass); border: 1px solid var(--line); border-radius: 20px; backdrop-filter: blur(22px) saturate(140%); -webkit-backdrop-filter: blur(22px) saturate(140%); box-shadow: 0 12px 40px rgba(0,0,0,.35), inset 0 1px 0 rgba(255,255,255,.08); }
  header { display:flex; align-items:center; justify-content:space-between; padding: 14px 16px; margin-bottom: 14px; }
  header h1 { margin:0; font-size: 18px; letter-spacing:.2px; }
  header .sub { font-size: 12px; color: var(--muted); margin-top:2px; }
  .pill { font-size: 12px; padding: 4px 10px; border-radius: 999px; background: rgba(79,140,255,.18); color:#bcd3ff; border:1px solid rgba(79,140,255,.35); }
  .card { padding: 14px; margin-bottom: 12px; }
  .row { display:flex; gap: 8px; align-items:center; }
  input[type=url], input[type=text] { flex:1; min-width:0; height: 44px; padding: 0 12px; border-radius: 12px; border:1px solid var(--line); background: rgba(4,9,18,.55); color: var(--text); font-size: 15px; outline:none; }
  input:focus { border-color: rgba(79,140,255,.75); box-shadow: 0 0 0 3px rgba(79,140,255,.2); }
  button { height: 44px; padding: 0 14px; border-radius: 12px; border: 1px solid rgba(79,140,255,.45); background: linear-gradient(180deg, rgba(79,140,255,.95), rgba(46,104,220,.95)); color: white; font-size: 14px; font-weight: 600; cursor:pointer; }
  button:active { transform: scale(.97); }
  button.ghost { background: rgba(255,255,255,.06); border-color: var(--line); color: var(--text); font-weight: 500; height: 34px; padding: 0 10px; font-size: 13px; border-radius: 10px; }
  button.danger { background: rgba(248,113,113,.14); border-color: rgba(248,113,113,.4); color:#fecaca; }
  button:disabled { opacity:.45; cursor: default; }
  .hint { font-size: 12px; color: var(--muted); margin-top: 8px; line-height: 1.5; }
  .task { padding: 12px 14px; margin-bottom: 10px; }
  .task .name { font-size: 14px; font-weight: 600; word-break: break-all; line-height: 1.4; }
  .task .meta { display:flex; justify-content:space-between; gap:8px; margin-top: 6px; font-size: 12px; color: var(--muted); }
  .bar { height: 6px; border-radius: 99px; background: rgba(255,255,255,.1); overflow:hidden; margin-top: 8px; }
  .bar > i { display:block; height:100%; width:0%; border-radius:99px; background: linear-gradient(90deg, #4f8cff, #34d399); transition: width .25s linear; }
  .status { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: rgba(255,255,255,.08); }
  .status.completed { color:#a7f3d0; background: rgba(52,211,153,.15); }
  .status.failed { color:#fecaca; background: rgba(248,113,113,.15); }
  .status.downloading, .status.merging, .status.probing { color:#bfdbfe; background: rgba(79,140,255,.18); }
  .actions { display:flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
  .empty { text-align:center; color: var(--muted); padding: 28px 10px; font-size: 14px; }
  .toast { position: fixed; left: 50%; bottom: 24px; transform: translateX(-50%); padding: 10px 16px; border-radius: 12px; background: rgba(10,16,28,.94); border:1px solid var(--line); font-size: 13px; opacity:0; pointer-events:none; transition: opacity .2s; max-width: 90vw; text-align:center; z-index: 20; }
  .toast.show { opacity: 1; }
  .code { letter-spacing: 4px; text-align:center; font-size: 26px; font-weight: 700; text-transform: uppercase; }
  .hidden { display: none !important; }
</style>
</head>
<body>
<div class="wrap">
  <header class="glass">
    <div>
      <h1>LocalDM 远程</h1>
      <div class="sub" id="subtitle">正在连接…</div>
    </div>
    <span class="pill" id="scopePill">未配对</span>
  </header>

  <section class="glass card hidden" id="pairCard">
    <div style="font-weight:600; margin-bottom:8px;">输入电脑端显示的一次性配对码</div>
    <div class="row">
      <input id="codeInput" type="text" autocomplete="off" autocapitalize="characters" placeholder="8 位配对码" maxlength="12" />
      <button id="redeemBtn">配对</button>
    </div>
    <div class="hint" id="pairHint">配对码仅在电脑端生成后 10 分钟内有效，使用一次即失效。手机与电脑需要连接同一个局域网。</div>
  </section>

  <section class="glass card hidden" id="addCard">
    <form id="addForm" class="row">
      <input id="urlInput" type="url" placeholder="粘贴下载链接（http / https）" autocomplete="off" />
      <button type="submit" id="addBtn">添加</button>
    </form>
    <div class="hint">任务会保存到电脑端 LocalDM 的默认下载目录，并出现在桌面的任务队列中。</div>
  </section>

  <section id="list" aria-live="polite"></section>
</div>
<div class="toast" id="toast"></div>

<script>
(function () {
  'use strict';
  var TOKEN_KEY = 'localdm_remote_token';
  var token = sessionStorage.getItem(TOKEN_KEY) || '';
  var scope = '';
  var expiresAt = '';
  var pollTimer = null;
  var lastTasks = [];

  function $(id) { return document.getElementById(id); }
  function toast(text) {
    var el = $('toast');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }
  function fmtBytes(n) {
    if (!n || n <= 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = 0, v = n;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    return v.toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
  }
  function fmtSpeed(n) {
    if (!n || n <= 0) return '0 B/s';
    return fmtBytes(n) + '/s';
  }
  var STATUS = { queued:'排队中', probing:'准备中', downloading:'下载中', paused:'已暂停', merging:'合并中', completed:'已完成', failed:'失败', cancelled:'已取消' };
  var SCOPE = { read:'只读', add:'仅添加', manage:'完整管理' };

  async function api(path, options) {
    options = options || {};
    options.headers = options.headers || {};
    if (token) options.headers['Authorization'] = 'Bearer ' + token;
    if (options.body) options.headers['Content-Type'] = 'application/json';
    var res = await fetch(path, options);
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (res.status === 401) {
      token = '';
      sessionStorage.removeItem(TOKEN_KEY);
      showPair('配对已失效，请输入电脑端新生成的配对码。');
      throw new Error((data && data.error) || 'unauthorized');
    }
    if (!res.ok || !data || data.ok === false) {
      throw new Error((data && data.error) || ('HTTP ' + res.status));
    }
    return data;
  }

  function showPair(message) {
    $('pairCard').classList.remove('hidden');
    $('addCard').classList.add('hidden');
    $('list').innerHTML = '';
    $('scopePill').textContent = '未配对';
    $('subtitle').textContent = '等待配对';
    if (message) $('pairHint').textContent = message;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  function showApp() {
    $('pairCard').classList.add('hidden');
    $('addCard').classList.toggle('hidden', scope === 'read');
    $('scopePill').textContent = SCOPE[scope] || scope;
    $('subtitle').textContent = expiresAt ? ('会话有效期至 ' + new Date(expiresAt).toLocaleString()) : '已连接';
    if (!pollTimer) pollTimer = setInterval(refresh, 2500);
    refresh();
  }

  function renderTasks(tasks) {
    var list = $('list');
    list.innerHTML = '';
    if (!tasks.length) {
      var empty = document.createElement('div');
      empty.className = 'glass empty';
      empty.textContent = '电脑端暂无下载任务';
      list.appendChild(empty);
      return;
    }
    tasks.forEach(function (task) {
      var card = document.createElement('div');
      card.className = 'glass task';
      var name = document.createElement('div');
      name.className = 'name';
      name.textContent = task.filename || task.id;
      card.appendChild(name);

      var meta = document.createElement('div');
      meta.className = 'meta';
      var left = document.createElement('span');
      var pct = task.totalBytes > 0 ? Math.min(100, Math.round(task.doneBytes / task.totalBytes * 1000) / 10) : (task.status === 'completed' ? 100 : 0);
      var parts = [pct.toFixed(1) + '%'];
      if (task.status === 'downloading' && task.speedBps > 0) parts.push(fmtSpeed(task.speedBps));
      if (task.totalBytes > 0) parts.push(fmtBytes(task.doneBytes) + ' / ' + fmtBytes(task.totalBytes));
      left.textContent = parts.join(' · ');
      var right = document.createElement('span');
      right.className = 'status ' + task.status;
      right.textContent = STATUS[task.status] || task.status;
      meta.appendChild(left);
      meta.appendChild(right);
      card.appendChild(meta);

      var bar = document.createElement('div');
      bar.className = 'bar';
      var fill = document.createElement('i');
      fill.style.width = pct + '%';
      bar.appendChild(fill);
      card.appendChild(bar);

      if (task.error && task.status === 'failed') {
        var err = document.createElement('div');
        err.className = 'hint';
        err.textContent = task.error.slice(0, 160);
        card.appendChild(err);
      }

      if (scope === 'manage') {
        var actions = document.createElement('div');
        actions.className = 'actions';
        function addBtn(label, action, danger) {
          var b = document.createElement('button');
          b.className = 'ghost' + (danger ? ' danger' : '');
          b.textContent = label;
          b.addEventListener('click', async function () {
            b.disabled = true;
            try {
              await api('/api/tasks/' + encodeURIComponent(task.id) + '/' + action, { method: 'POST', body: '{}' });
              toast('操作成功');
              refresh();
            } catch (e) { toast('操作失败：' + e.message); }
            finally { b.disabled = false; }
          });
          actions.appendChild(b);
        }
        if (['downloading','queued','probing','merging'].indexOf(task.status) >= 0) addBtn('暂停', 'pause');
        if (['paused','failed','cancelled'].indexOf(task.status) >= 0) addBtn('继续', 'resume');
        if (task.status === 'failed' || task.status === 'cancelled') addBtn('重试', 'retry');
        card.appendChild(actions);
      }
      list.appendChild(card);
    });
  }

  async function refresh() {
    if (!token) return;
    try {
      var data = await api('/api/status');
      scope = data.scope || scope;
      expiresAt = data.expiresAt || expiresAt;
      lastTasks = data.tasks || [];
      renderTasks(lastTasks);
      $('scopePill').textContent = SCOPE[scope] || scope;
      $('addCard').classList.toggle('hidden', scope === 'read');
    } catch (e) {
      if (token) toast('连接失败：' + e.message);
    }
  }

  async function redeem() {
    var code = ($('codeInput').value || '').trim().toUpperCase();
    if (!code) { toast('请输入配对码'); return; }
    $('redeemBtn').disabled = true;
    try {
      var res = await fetch('/api/pair/redeem', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code, label: (navigator.userAgent || '').slice(0, 80) })
      });
      var data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || '配对失败');
      token = data.token;
      scope = data.scope;
      expiresAt = data.expiresAt;
      sessionStorage.setItem(TOKEN_KEY, token);
      $('codeInput').value = '';
      showApp();
      toast('配对成功');
    } catch (e) {
      toast('配对失败：' + e.message);
    } finally {
      $('redeemBtn').disabled = false;
    }
  }

  $('redeemBtn').addEventListener('click', redeem);
  $('codeInput').addEventListener('keydown', function (e) { if (e.key === 'Enter') redeem(); });
  $('addForm').addEventListener('submit', async function (e) {
    e.preventDefault();
    var url = ($('urlInput').value || '').trim();
    if (!url) return;
    $('addBtn').disabled = true;
    try {
      await api('/api/tasks', { method: 'POST', body: JSON.stringify({ url: url }) });
      $('urlInput').value = '';
      toast('已添加到电脑端队列');
      refresh();
    } catch (err) {
      toast('添加失败：' + err.message);
    } finally { $('addBtn').disabled = false; }
  });

  async function boot() {
    var code = '';
    try { code = new URLSearchParams(location.search).get('code') || ''; } catch (e) { code = ''; }
    if (code) {
      $('codeInput').value = code.toUpperCase();
      try { history.replaceState(null, '', '/'); } catch (e) {}
      await redeem();
      return;
    }
    if (token) {
      try {
        var data = await api('/api/status');
        scope = data.scope;
        expiresAt = data.expiresAt;
        showApp();
        return;
      } catch (e) { showPair('会话已失效，请重新配对。'); return; }
    }
    showPair();
  }
  boot();
})();
</script>
</body>
</html>`;