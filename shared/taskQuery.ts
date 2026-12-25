/** Filtering and sorting helpers shared by renderer and smoke tests. */

import type { Category, DownloadTask, StatusBucket } from './types';

export type TaskSortKey = 'created' | 'name' | 'progress' | 'speed' | 'size' | 'priority';
export type SortDirection = 'asc' | 'desc';

export const TASK_SORT_LABELS: Record<TaskSortKey, string> = {
  created: '添加时间',
  name: '名称',
  progress: '进度',
  speed: '速度',
  size: '大小',
  priority: '优先级',
};

export function matchesTaskQuery(task: DownloadTask, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  const haystack = `${task.filename || ''}\n${task.title || ''}\n${task.url || ''}`.toLowerCase();
  return haystack.includes(query);
}

export function filterTaskList(
  tasks: DownloadTask[],
  bucket: StatusBucket,
  category: Category | null,
  query = '',
): DownloadTask[] {
  return tasks.filter((task) => {
    if (
      bucket === 'active' &&
      !(
        task.status === 'downloading' ||
        task.status === 'queued' ||
        task.status === 'probing' ||
        task.status === 'paused' ||
        task.status === 'merging'
      )
    ) {
      return false;
    }
    if (bucket === 'completed' && task.status !== 'completed') return false;
    if (category && task.category !== category) return false;
    if (!matchesTaskQuery(task, query)) return false;
    return true;
  });
}

function progressRatio(task: DownloadTask): number {
  if (task.status === 'completed') return 1;
  if (!task.totalBytes || task.totalBytes <= 0) return 0;
  return Math.min(1, Math.max(0, task.doneBytes / task.totalBytes));
}

export function sortTaskList(
  tasks: DownloadTask[],
  key: TaskSortKey,
  direction: SortDirection,
): DownloadTask[] {
  const sign = direction === 'asc' ? 1 : -1;
  const priorityOf = (task: DownloadTask): number => task.priority ?? 1;
  const compare = (a: DownloadTask, b: DownloadTask): number => {
    let diff = 0;
    switch (key) {
      case 'created':
        diff = a.createdAt.localeCompare(b.createdAt);
        break;
      case 'name':
        diff = (a.filename || '').localeCompare(b.filename || '', 'zh-CN');
        break;
      case 'progress':
        diff = progressRatio(a) - progressRatio(b);
        break;
      case 'speed':
        diff = (a.speedBps || 0) - (b.speedBps || 0);
        break;
      case 'size':
        diff = (a.totalBytes || 0) - (b.totalBytes || 0);
        break;
      case 'priority':
        // Smaller number = higher priority, so ascending order is 高 → 普通 → 低.
        diff = priorityOf(a) - priorityOf(b);
        break;
    }
    if (diff !== 0) return diff * sign;
    // Stable tie-breaker: newest first.
    return b.createdAt.localeCompare(a.createdAt);
  };
  return [...tasks].sort(compare);
}

export function normalizePriorityInput(value: unknown): 0 | 1 | 2 {
  return value === 0 || value === 2 ? value : 1;
}