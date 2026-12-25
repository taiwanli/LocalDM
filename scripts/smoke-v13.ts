import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildMediaExtraArgs, parsePlaylistJson } from '../shared/media';
import {
  buildProxyBypassRules,
  parseBypassDomains,
  proxyForUrl,
  shouldBypassProxy,
} from '../shared/proxy';
import {
  feedItemKey,
  itemDownloadUrl,
  matchFeedItem,
  parseFeed,
  validateFeedRegex,
} from '../shared/rss';
import {
  computeNextOccurrence,
  isValidRecurrenceRule,
  resolveMissedRecurrence,
} from '../shared/schedule';
import {
  prepareImportedTask,
  remapSavePath,
  serializeTasks,
  parseTaskTransfer,
} from '../shared/taskTransfer';
import type { DownloadTask } from '../shared/types';
import { isPortableAssetName, parseReleaseList } from '../electron/updater';
import { HashIndex } from '../electron/engine/hashIndex';
import { TrafficTracker } from '../electron/traffic';
import { SubscriptionManager } from '../electron/subscriptions';
import { LocalApiServer } from '../electron/api/server';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`[smoke-v13] ${message}`);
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

async function main(): Promise<void> {
  const workDir = path.join(process.cwd(), 'scripts', '.tmp-v13');
  await fsp.rm(workDir, { recursive: true, force: true });
  await fsp.mkdir(workDir, { recursive: true });

  // ---------- recurrence schedule ----------
  assert(isValidRecurrenceRule('daily') && isValidRecurrenceRule('none'), 'recurrence whitelist');
  assert(!isValidRecurrenceRule('hourly'), 'invalid recurrence rejected');
  const after = new Date(2026, 11, 25, 10, 0, 0); // Friday 10:00
  const daily = computeNextOccurrence('daily', '09:30', undefined, after);
  assert(Boolean(daily) && daily!.getDate() === 26 && daily!.getHours() === 9 && daily!.getMinutes() === 30, 'daily next day');
  const sameDay = computeNextOccurrence('daily', '18:00', undefined, after);
  assert(Boolean(sameDay) && sameDay!.getDate() === 25 && sameDay!.getHours() === 18, 'daily later today');
  const weekend = computeNextOccurrence('weekdays', '09:00', undefined, new Date(2026, 11, 26, 10, 0, 0));
  assert(Boolean(weekend) && weekend!.getDay() === 1 && weekend!.getDate() === 28, 'weekdays skips weekend');
  const weekly = computeNextOccurrence('weekly', '08:00', 0, after);
  assert(Boolean(weekly) && weekly!.getDay() === 0 && weekly!.getDate() === 27, 'weekly sunday');
  assert(computeNextOccurrence('none', '08:00', 0, after) === null, 'none returns null');
  assert(computeNextOccurrence('daily', 'bad', undefined, after) === null, 'bad time returns null');
  const overdue = { repeatRule: 'daily' as const, repeatTime: '09:00', scheduledAt: new Date(2026, 11, 24, 9, 0, 0).toISOString() };
  assert(resolveMissedRecurrence({ ...overdue, repeatCatchUp: true }, after) === overdue.scheduledAt, 'catch-up keeps overdue slot');
  const skipped = resolveMissedRecurrence({ ...overdue, repeatCatchUp: false }, after);
  assert(Boolean(skipped) && Date.parse(skipped!) > after.getTime(), 'missed slot skips to future');

  // ---------- proxy bypass ----------
  assert(parseBypassDomains('Example.com; *.foo.org\nlocalhost').join('|') === 'example.com|*.foo.org|localhost', 'parse bypass list');
  assert(shouldBypassProxy('https://sub.example.com/a', 'example.com') === true, 'subdomain bypass');
  assert(shouldBypassProxy('https://notexample.com/a', 'example.com') === false, 'suffix spoof rejected');
  assert(proxyForUrl('https://a.example.com/x', 'http://127.0.0.1:7890', 'example.com') === '', 'bypass returns direct');
  assert(proxyForUrl('https://other.com/x', 'http://127.0.0.1:7890', 'example.com') === 'http://127.0.0.1:7890', 'other uses proxy');
  assert(buildProxyBypassRules('example.com').includes('<-loopback>'), 'chromium rules keep loopback override');
  assert(buildProxyBypassRules('example.com').includes('*.example.com'), 'chromium rules add wildcard');

  // ---------- RSS / Atom ----------
  const rssXml = `<?xml version="1.0"?><rss><channel><title>Demo Feed</title>
    <item><title>Album &amp; Track One</title><link>https://example.com/post/1</link><guid>g1</guid>
    <enclosure url="https://cdn.example.com/a.mp3" length="10" type="audio/mpeg"/><pubDate>Fri, 25 Dec 2026 08:00:00 GMT</pubDate></item>
    <item><title>Album Track Two</title><link>https://example.com/post/2</link></item></channel></rss>`;
  const rss = parseFeed(rssXml);
  assert(rss.title === 'Demo Feed' && rss.items.length === 2, 'rss parse');
  assert(rss.items[0].title === 'Album & Track One', 'rss entity decode');
  assert(itemDownloadUrl(rss.items[0], 'enclosure') === 'https://cdn.example.com/a.mp3', 'enclosure preferred');
  assert(itemDownloadUrl(rss.items[0], 'link') === 'https://example.com/post/1', 'link mode');
  assert(itemDownloadUrl(rss.items[1], 'enclosure') === 'https://example.com/post/2', 'fallback to link');
  assert(feedItemKey(rss.items[0]) === 'g1', 'guid key');
  assert(matchFeedItem(rss.items[1], { includeKeywords: 'track two' }) === true, 'keyword include');
  assert(matchFeedItem(rss.items[1], { includeKeywords: 'track', excludeKeywords: 'two' }) === false, 'keyword exclude');
  assert(matchFeedItem(rss.items[0], { includeKeywords: '^album.*one', useRegex: true }) === true, 'regex include');
  assert(validateFeedRegex('(') !== null && validateFeedRegex('^ok$') === null, 'regex validation');
  const atomXml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Demo</title>
    <entry><title>Atom One</title><id>urn:1</id><link rel="alternate" href="https://example.com/atom/1"/></entry></feed>`;
  const atom = parseFeed(atomXml);
  assert(atom.title === 'Atom Demo' && atom.items.length === 1, 'atom parse');
  assert(atom.items[0].link === 'https://example.com/atom/1', 'atom alternate link');

  // ---------- task transfer ----------
  const exportTask = makeTask({ id: 'keep-1', savePath: 'C:\\Users\\Old\\Downloads\\Music\\a.mp3', category: 'music', status: 'completed', speedBps: 9999, repeatRule: 'daily' });
  const exported = serializeTasks([exportTask], 'C:\\Users\\Old\\Downloads');
  const parsed = parseTaskTransfer(exported);
  assert(parsed.rootDir === 'C:\\Users\\Old\\Downloads' && parsed.tasks.length === 1, 'transfer roundtrip');
  assert(parsed.tasks[0].speedBps === 0 && parsed.tasks[0].repeatRule === 'daily', 'transfer sanitizes speed and keeps recurrence');
  const remapped = remapSavePath('c:\\users\\old\\downloads\\Music\\a.mp3', 'C:\\Users\\Old\\Downloads', 'E:\\DL');
  assert(remapped.remapped && remapped.savePath === 'E:\\DL\\Music\\a.mp3', 'case-insensitive path remap');
  const prepNew = prepareImportedTask(parsed.tasks[0], {
    existingIds: new Set(),
    fromRoot: parsed.rootDir,
    toRoot: 'E:\\DL',
    newId: () => 'fresh-id',
  });
  assert(!prepNew.renamedId && prepNew.task.status === 'completed' && prepNew.remapped, 'import completed task');
  const prepDup = prepareImportedTask({ ...parsed.tasks[0], status: 'downloading' }, {
    existingIds: new Set(['keep-1']),
    fromRoot: parsed.rootDir,
    toRoot: 'E:\\DL',
    newId: () => 'fresh-id',
  });
  assert(prepDup.renamedId && prepDup.task.id === 'fresh-id' && prepDup.task.status === 'paused', 'id collision renamed and status paused');
  const bareArray = parseTaskTransfer(JSON.stringify([{ ...exportTask }]));
  assert(bareArray.tasks.length === 1, 'bare array accepted');

  // ---------- media extras + playlist ----------
  const subArgs = buildMediaExtraArgs({ subtitles: true, thumbnail: false, hasFfmpeg: true });
  assert(subArgs.includes('--write-subs') && subArgs.includes('--embed-subs') && subArgs.includes('--convert-subs'), 'subtitle args with ffmpeg');
  const noFfmpeg = buildMediaExtraArgs({ subtitles: true, thumbnail: true, hasFfmpeg: false });
  assert(!noFfmpeg.includes('--embed-subs') && !noFfmpeg.includes('--embed-thumbnail') && noFfmpeg.includes('--write-thumbnail'), 'no embed without ffmpeg');
  const audioArgs = buildMediaExtraArgs({ quality: 'audio', audioFormat: 'mp3', hasFfmpeg: true });
  assert(audioArgs.includes('--extract-audio') && audioArgs.includes('--audio-format') && audioArgs.includes('mp3'), 'audio extraction args');
  assert(!buildMediaExtraArgs({ quality: 'best', audioFormat: 'mp3', hasFfmpeg: true }).includes('--extract-audio'), 'audio format ignored for video quality');
  const playlist = parsePlaylistJson({
    title: 'Collection',
    webpage_url: 'https://www.youtube.com/playlist?list=X',
    entries: [
      { id: 'a', title: 'One', webpage_url: 'https://www.youtube.com/watch?v=1' },
      { id: 'b', title: 'Two', url: 'https://www.youtube.com/watch?v=2' },
      { id: 'c', title: 'Bad', url: 'not-a-url' },
    ],
  });
  assert(playlist.title === 'Collection' && playlist.entries.length === 2, 'playlist filters invalid entries');
  assert(playlist.entries[1].url === 'https://www.youtube.com/watch?v=2', 'playlist keeps url fallback');

  // ---------- updater channels ----------
  const releases = [
    { tag_name: 'v1.3.0', draft: false, prerelease: false, assets: [] },
    { tag_name: 'v1.4.0-beta.1', draft: false, prerelease: true, assets: [] },
    { tag_name: 'v9.9.9', draft: true, prerelease: false, assets: [] },
  ];
  const stable = parseReleaseList(releases, '1.2.0', 'stable');
  assert(stable.latestVersion === '1.3.0' && stable.channel === 'stable' && stable.hasUpdate, 'stable ignores prerelease/draft');
  const pre = parseReleaseList(releases, '1.2.0', 'prerelease');
  assert(pre.latestVersion === '1.4.0-beta.1' && pre.prerelease === true && pre.channel === 'prerelease', 'prerelease picks beta');
  assert(isPortableAssetName('LocalDM-1.3.0-portable.exe') && !isPortableAssetName('LocalDM-1.3.0-setup.exe'), 'portable detection');

  // ---------- hash index / dedupe ----------
  const f1 = path.join(workDir, 'dup1.bin');
  const f2 = path.join(workDir, 'dup2.bin');
  const f3 = path.join(workDir, 'unique.bin');
  fs.writeFileSync(f1, 'same-content');
  fs.writeFileSync(f2, 'same-content');
  fs.writeFileSync(f3, 'other-content');
  const hash1 = crypto.createHash('sha256').update('same-content').digest('hex');
  const hash3 = crypto.createHash('sha256').update('other-content').digest('hex');
  const index = new HashIndex(path.join(workDir, 'hash-index.json'));
  index.record({ taskId: 'task-a', filename: 'dup1.bin', path: f1, sha256: hash1, size: 12, createdAt: '2026-12-20T00:00:00.000Z' });
  index.record({ taskId: 'task-b', filename: 'dup2.bin', path: f2, sha256: hash1, size: 12, createdAt: '2026-12-21T00:00:00.000Z' });
  index.record({ taskId: 'task-c', filename: 'unique.bin', path: f3, sha256: hash3, size: 13, createdAt: '2026-12-22T00:00:00.000Z' });
  assert(index.findByHash(hash1, 'task-a').length === 1 && index.findByHash(hash1, 'task-a')[0].taskId === 'task-b', 'findByHash excludes self');
  const groups = index.duplicateGroups();
  assert(groups.length === 1 && groups[0].files.length === 2 && groups[0].suggestedKeep === f1, 'duplicate group keeps earliest');
  assert(index.ownsPath(f2) && !index.ownsPath(path.join(workDir, 'nope.bin')), 'ownsPath');
  fs.rmSync(f2);
  assert(index.pruneMissing() === 1 && index.list().length === 2, 'pruneMissing removes deleted files');
  const reloaded = new HashIndex(path.join(workDir, 'hash-index.json'));
  assert(reloaded.list().length === 2, 'hash index persists');

  // ---------- traffic tracker ----------
  const tracker = new TrafficTracker(path.join(workDir, 'traffic.json'));
  const dlTask = makeTask({ id: 'dl-1', status: 'downloading', speedBps: 1000 });
  const t0 = new Date(2026, 11, 25, 12, 0, 0).getTime();
  tracker.sample([dlTask], t0);
  tracker.sample([{ ...dlTask, speedBps: 2000 }], t0 + 2000);
  let snap = tracker.snapshot(new Date(t0 + 2000));
  assert(snap.totalBytes === 3000 && snap.todayBytes === 3000, 'trapezoid integration');
  assert(snap.taskSamples['dl-1']?.length === 2 && snap.globalSamples.length === 2, 'samples recorded');
  tracker.flush(true);
  const tracker2 = new TrafficTracker(path.join(workDir, 'traffic.json'));
  assert(tracker2.snapshot(new Date(t0 + 2000)).totalBytes === 3000, 'traffic persists totals');

  // ---------- subscriptions ----------
  const addedTasks: Array<{ url: string; title?: string }> = [];
  const feedXml = `<?xml version="1.0"?><rss><channel><title>Feed</title>
    <item><title>Lesson 1</title><link>https://example.com/1</link><enclosure url="https://cdn.example.com/1.mp3"/></item>
    <item><title>Other</title><link>https://example.com/2</link><enclosure url="https://cdn.example.com/2.mp3"/></item>
  </channel></rss>`;
  const manager = new SubscriptionManager(path.join(workDir, 'subscriptions.json'), {
    fetchText: async () => feedXml,
    addTask: async (url, options) => {
      addedTasks.push({ url, title: options.title });
    },
  });
  let feeds = manager.save({ url: 'https://example.com/feed.xml', name: 'Demo', includeKeywords: 'lesson', intervalMinutes: 30 });
  assert(feeds.length === 1 && feeds[0].name === 'Demo', 'subscription saved');
  const results = await manager.check(feeds[0].id);
  assert(results.length === 1 && results[0].added === 1 && results[0].matched === 1, 'subscription filter adds single match');
  assert(addedTasks.length === 1 && addedTasks[0].url === 'https://cdn.example.com/1.mp3', 'enclosure task created');
  const second = await manager.check(feeds[0].id);
  assert(second[0].added === 0, 'seen items not re-downloaded');
  let invalidRegex = false;
  try {
    manager.save({ url: 'https://example.com/f.xml', includeKeywords: '[', useRegex: true });
  } catch {
    invalidRegex = true;
  }
  assert(invalidRegex, 'invalid regex rejected');
  let invalidUrl = false;
  try {
    manager.save({ url: 'file:///etc/passwd' });
  } catch {
    invalidUrl = true;
  }
  assert(invalidUrl, 'non-http subscription rejected');
  feeds = manager.remove(feeds[0].id);
  assert(feeds.length === 0, 'subscription removed');

  // ---------- API: read-only, dynamic token, audit ----------
  const audit: Array<{ method: string; path: string; status: number }> = [];
  let currentToken = 'token-one';
  let readOnly = false;
  const createdBodies: Array<Record<string, unknown>> = [];
  const api = new LocalApiServer({
    port: 18799,
    token: 'token-one',
    getToken: () => currentToken,
    requireToken: true,
    getRequireToken: () => true,
    getReadOnly: () => readOnly,
    onAudit: (entry) => audit.push(entry),
    onCapture: async () => ({ ok: true }),
    tasks: {
      list: () => [],
      get: () => undefined,
      create: async (body) => {
        createdBodies.push(body as unknown as Record<string, unknown>);
        return { id: 'api-new', ...body };
      },
      pause: async () => undefined,
      resume: async () => undefined,
      remove: async () => undefined,
    },
  });
  await api.start();
  try {
    const health = await fetch('http://127.0.0.1:18799/health');
    assert(health.status === 200, 'health without token');
    const unauthorized = await fetch('http://127.0.0.1:18799/tasks');
    assert(unauthorized.status === 401, 'old/missing token rejected');
    currentToken = 'token-two';
    const authorized = await fetch('http://127.0.0.1:18799/tasks', {
      headers: { Authorization: 'Bearer token-two' },
    });
    assert(authorized.status === 200, 'rotated token accepted');
    const createRes = await fetch('http://127.0.0.1:18799/tasks', {
      method: 'POST',
      headers: { Authorization: 'Bearer token-two', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: 'https://example.com/video',
        mediaSubtitles: true,
        mediaAudioFormat: 'mp3',
        repeatRule: 'daily',
        repeatTime: '09:30',
        repeatCatchUp: false,
      }),
    });
    assert(createRes.status === 200, 'create task through API');
    assert(
      createdBodies[0]?.mediaSubtitles === true &&
        createdBodies[0]?.mediaAudioFormat === 'mp3' &&
        createdBodies[0]?.repeatRule === 'daily' &&
        createdBodies[0]?.repeatTime === '09:30' &&
        createdBodies[0]?.repeatCatchUp === false,
      'API create forwards media/repeat fields',
    );
    const badTime = await fetch('http://127.0.0.1:18799/tasks', {
      method: 'POST',
      headers: { Authorization: 'Bearer token-two', 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/video', repeatRule: 'daily', repeatTime: '25:99' }),
    });
    assert(badTime.status === 400, 'invalid repeatTime rejected');
    readOnly = true;
    const blocked = await fetch('http://127.0.0.1:18799/tasks', {
      method: 'POST',
      headers: { Authorization: 'Bearer token-two', 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/video' }),
    });
    assert(blocked.status === 403, 'read-only blocks mutation');
    const blockedBody = (await blocked.json()) as { error?: string };
    assert(blockedBody.error === 'read_only', 'read-only error code');
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert(audit.length >= 4, 'audit records responses');
    assert(audit.some((e) => e.status === 401) && audit.some((e) => e.status === 403), 'audit captures statuses');
  } finally {
    await api.stop();
  }

  await fsp.rm(workDir, { recursive: true, force: true });
  console.log('smoke-v13: OK');
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});