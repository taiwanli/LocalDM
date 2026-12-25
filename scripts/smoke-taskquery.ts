import { filterTaskList, matchesTaskQuery, sortTaskList } from '../shared/taskQuery';
import { normalizeTaskPriority, type DownloadTask } from '../shared/types';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`[smoke-taskquery] ${message}`);
}

function task(partial: Partial<DownloadTask> & Pick<DownloadTask, 'id' | 'filename'>): DownloadTask {
  return {
    url: 'https://example.com/file.bin',
    savePath: `D:/Downloads/${partial.filename}`,
    category: 'other',
    status: 'completed',
    totalBytes: 100,
    doneBytes: 100,
    speedBps: 0,
    etaSeconds: null,
    canResume: false,
    mediaKind: 'direct',
    segments: [],
    headers: {},
    createdAt: '2026-12-25T10:00:00.000Z',
    updatedAt: '2026-12-25T10:00:00.000Z',
    ...partial,
  };
}

function main(): void {
  const tasks: DownloadTask[] = [
    task({
      id: 'a',
      filename: 'alpha.iso',
      url: 'https://mirror.example.org/ubuntu-24.04.iso',
      status: 'downloading',
      category: 'other',
      totalBytes: 1000,
      doneBytes: 500,
      speedBps: 50,
      priority: 2,
      createdAt: '2026-12-25T10:00:01.000Z',
    }),
    task({
      id: 'b',
      filename: 'Beta-Model.gguf',
      url: 'https://example.com/models/beta.gguf',
      status: 'completed',
      category: 'model',
      totalBytes: 500,
      doneBytes: 500,
      speedBps: 0,
      priority: 1,
      createdAt: '2026-12-25T10:00:03.000Z',
      title: '测试标题',
    }),
    task({
      id: 'c',
      filename: 'gamma.zip',
      url: 'https://example.com/archive/gamma.zip',
      status: 'paused',
      category: 'archive',
      totalBytes: 800,
      doneBytes: 200,
      speedBps: 0,
      priority: 0,
      createdAt: '2026-12-25T10:00:02.000Z',
    }),
    task({
      id: 'd',
      filename: 'delta.mp4',
      url: 'https://example.com/video/delta.mp4',
      status: 'failed',
      category: 'video',
      totalBytes: 2000,
      doneBytes: 100,
      priority: 1,
      createdAt: '2026-12-25T10:00:04.000Z',
    }),
  ];

  // --- filtering ---
  assert(filterTaskList(tasks, 'all', null).length === 4, 'all bucket');
  const activeIds = filterTaskList(tasks, 'active', null).map((t) => t.id);
  assert(activeIds.join(',') === 'a,c', `active bucket got=${activeIds.join(',')}`);
  assert(filterTaskList(tasks, 'completed', null).map((t) => t.id).join(',') === 'b', 'completed bucket');
  assert(filterTaskList(tasks, 'all', 'model').map((t) => t.id).join(',') === 'b', 'category filter');

  // --- search ---
  assert(matchesTaskQuery(tasks[0], '  UBUNTU-24  '), 'query matches url case-insensitively');
  assert(matchesTaskQuery(tasks[1], 'beta-model'), 'query matches filename');
  assert(matchesTaskQuery(tasks[1], '测试标题'), 'query matches title');
  assert(!matchesTaskQuery(tasks[0], 'gamma'), 'non-match');
  assert(filterTaskList(tasks, 'all', null, 'example.com').length === 3, 'url query filter');
  assert(filterTaskList(tasks, 'all', null, 'model').length === 1, 'query + category combined');
  assert(filterTaskList(tasks, 'all', null, '   ').length === 4, 'blank query ignores');

  // --- sorting ---
  assert(
    sortTaskList(tasks, 'created', 'desc').map((t) => t.id).join(',') === 'd,b,c,a',
    'created desc',
  );
  assert(
    sortTaskList(tasks, 'created', 'asc').map((t) => t.id).join(',') === 'a,c,b,d',
    'created asc',
  );
  assert(
    sortTaskList(tasks, 'name', 'asc').map((t) => t.id)[0] === 'a',
    'name asc starts with alpha',
  );
  assert(
    sortTaskList(tasks, 'progress', 'desc').map((t) => t.id).join(',') === 'b,a,c,d',
    `progress desc got=${sortTaskList(tasks, 'progress', 'desc').map((t) => t.id).join(',')}`,
  );
  assert(
    sortTaskList(tasks, 'speed', 'desc')[0].id === 'a',
    'speed desc',
  );
  assert(
    sortTaskList(tasks, 'size', 'desc').map((t) => t.id).join(',') === 'd,a,c,b',
    'size desc',
  );
  // Equal priorities fall back to newest-first, so asc is c(高), d(普通,新), b(普通,旧), a(低).
  assert(
    sortTaskList(tasks, 'priority', 'asc').map((t) => t.id).join(',') === 'c,d,b,a',
    `priority asc got=${sortTaskList(tasks, 'priority', 'asc').map((t) => t.id).join(',')}`,
  );
  assert(
    sortTaskList(tasks, 'priority', 'desc').map((t) => t.id).join(',') === 'a,d,b,c',
    `priority desc got=${sortTaskList(tasks, 'priority', 'desc').map((t) => t.id).join(',')}`,
  );
  // Original array is not mutated.
  assert(tasks.map((t) => t.id).join(',') === 'a,b,c,d', 'sort does not mutate input');

  // --- priority normalization ---
  assert(normalizeTaskPriority(0) === 0, 'priority 0 kept');
  assert(normalizeTaskPriority(2) === 2, 'priority 2 kept');
  assert(normalizeTaskPriority(1) === 1, 'priority 1 kept');
  assert(normalizeTaskPriority(undefined) === 1, 'undefined priority defaults to 1');
  assert(normalizeTaskPriority('high') === 1, 'garbage priority defaults to 1');

  console.log('smoke-taskquery: OK');
  console.log('  filter bucket/category/search ok');
  console.log('  sort created/name/progress/speed/size/priority ok');
  console.log('  priority normalization ok');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}