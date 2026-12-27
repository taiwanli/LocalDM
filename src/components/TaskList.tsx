import { useEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import type { Category, DownloadTask, TaskPriority } from '@shared/types';
import { computeVirtualWindow } from '@shared/virtualList';
import { CATEGORY_LABELS, STATUS_LABELS, TASK_PRIORITY_LABELS } from '@shared/types';
import type { BatchUpdatePatch } from '@shared/ipc';
import {
  TASK_SORT_LABELS,
  type SortDirection,
  type TaskSortKey,
} from '@shared/taskQuery';
import { Glass, SearchField, Select } from 'glisse';
import { AnimatePresence, motion } from 'motion/react';
import { formatEta, formatSpeed, percent } from '../utils/format';
import { t as tr } from '../i18n';
import { EASE_OUT, SPRING_SOFT } from '../utils/motion';
import { AppButton } from './ui/AppButton';
import { Icon } from './ui/Icon';

interface Props {
  tasks: DownloadTask[];
  selectedIds: string[];
  query: string;
  onQueryChange: (value: string) => void;
  sortKey: TaskSortKey;
  sortDirection: SortDirection;
  onSortKeyChange: (key: TaskSortKey) => void;
  onToggleSortDirection: () => void;
  onSelect: (id: string, toggle: boolean) => void;
  onSelectAll: () => void;
  onClearSelection: () => void;
  onOpenDetail: (id: string) => void;
  onRevealInFolder?: (task: DownloadTask) => void;
  onOpenFile?: (task: DownloadTask) => void;
  onSetPriority?: (id: string, priority: TaskPriority) => void;
  onMoveQueue?: (id: string, direction: 'up' | 'down') => void;
  onReorderQueue?: (id: string, targetId: string) => void;
  onBatchUpdate?: (ids: string[], patch: BatchUpdatePatch) => Promise<unknown> | void;
  onRequestDelete?: (ids: string[]) => void;
  page?: number;
  pageCount?: number;
  totalCount?: number;
  pageSize?: number;
  onPageChange?: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
}

function formatScheduled(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

type MenuState = { x: number; y: number; task: DownloadTask } | null;

const PRIORITY_OPTIONS: TaskPriority[] = [0, 1, 2];

/** Task list with search, sort, multi-select, priority and delete-file actions. */
export function TaskList({
  tasks,
  selectedIds,
  query,
  onQueryChange,
  sortKey,
  sortDirection,
  onSortKeyChange,
  onToggleSortDirection,
  onSelect,
  onSelectAll,
  onClearSelection,
  onOpenDetail,
  onRevealInFolder,
  onOpenFile,
  onSetPriority,
  onMoveQueue,
  onReorderQueue,
  onBatchUpdate,
  onRequestDelete,
  page = 1,
  pageCount = 1,
  totalCount,
  pageSize = 50,
  onPageChange,
  onPageSizeChange,
}: Props) {
  const [menu, setMenu] = useState<MenuState>(null);
  const [batchDir, setBatchDir] = useState('');
  const [batchMsg, setBatchMsg] = useState<string | null>(null);
  const dragIdRef = useRef<string | null>(null);
  const headerCheckbox = useRef<HTMLInputElement>(null);
  const listBodyRef = useRef<HTMLDivElement>(null);
  const closeMenu = () => setMenu(null);
  const [virtualScrollTop, setVirtualScrollTop] = useState(0);
  const [virtualViewport, setVirtualViewport] = useState(640);
  const [virtualRowHeight, setVirtualRowHeight] = useState(52);
  const VIRTUAL_THRESHOLD = 80;
  const virtualized = tasks.length > VIRTUAL_THRESHOLD;

  useEffect(() => {
    const el = listBodyRef.current;
    if (!el) return;
    const measure = (): void => {
      setVirtualViewport(el.clientHeight || 640);
      const firstRow = el.querySelector<HTMLElement>('.task-row');
      if (firstRow && firstRow.offsetHeight > 0) setVirtualRowHeight(firstRow.offsetHeight);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [tasks.length, virtualized]);

  useEffect(() => {
    const el = listBodyRef.current;
    if (!el) return;
    el.scrollTop = 0;
    setVirtualScrollTop(0);
  }, [page, query, sortKey, sortDirection]);

  const virtualWindow = useMemo(
    () =>
      virtualized
        ? computeVirtualWindow(tasks.length, virtualScrollTop, virtualViewport, virtualRowHeight, 6)
        : { start: 0, end: tasks.length, top: 0, bottom: 0, totalHeight: 0 },
    [virtualized, tasks.length, virtualScrollTop, virtualViewport, virtualRowHeight],
  );
  const renderTasks = virtualized ? tasks.slice(virtualWindow.start, virtualWindow.end) : tasks;

  const selectedCount = tasks.filter((task) => selectedIds.includes(task.id)).length;
  const allSelected = tasks.length > 0 && selectedCount === tasks.length;
  const runBatch = (patch: BatchUpdatePatch, label: string): void => {
    if (!onBatchUpdate || selectedIds.length === 0) return;
    setBatchMsg(null);
    void Promise.resolve(onBatchUpdate(selectedIds, patch))
      .then(() => setBatchMsg(`已批量更新 ${selectedIds.length} 项：${label}`))
      .catch((error: unknown) => setBatchMsg(error instanceof Error ? error.message : String(error)));
  };

  useEffect(() => {
    if (headerCheckbox.current) {
      headerCheckbox.current.indeterminate = selectedCount > 0 && !allSelected;
    }
  }, [selectedCount, allSelected]);

  const sortItems = (Object.keys(TASK_SORT_LABELS) as TaskSortKey[]).map((key) => ({
    value: key,
    label: tr(TASK_SORT_LABELS[key]),
  }));

  return (
    <section className="list-slot" onClick={closeMenu}>
      <Glass className="list-shell">
        <div className="list-tools">
          <SearchField
            className="list-search"
            value={query}
            onValueChange={onQueryChange}
            placeholder={tr('搜索文件名 / 链接')}
            aria-label={tr('搜索文件名 / 链接')}
            size="sm"
            spellCheck={false}
          />
          <Select
            className="list-sort-select"
            items={sortItems}
            value={sortKey}
            onValueChange={(value) => onSortKeyChange(value as TaskSortKey)}
            size="sm"
            aria-label={tr('排序字段')}
            title={tr('排序字段')}
          />
          <AppButton
            variant="quiet"
            size="sm"
            icon={<Icon name={sortDirection === 'asc' ? 'sort' : 'sort'} size={14} />}
            onClick={onToggleSortDirection}
            title={tr('切换升序 / 降序')}
          >
            {sortDirection === 'asc' ? tr('↑ 升序') : tr('↓ 降序')}
          </AppButton>
          {selectedCount > 0 && (
            <span className="sel-count">
              {tr('已选')} {selectedCount} {tr('项')}
            </span>
          )}
          {selectedCount > 0 && onBatchUpdate && (
            <span className="batch-tools" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <select
                className="ldm-select pager-select"
                value=""
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => {
                  if (e.target.value === '') return;
                  runBatch({ priority: Number(e.target.value) as TaskPriority }, `优先级=${TASK_PRIORITY_LABELS[Number(e.target.value) as TaskPriority]}`);
                  e.target.value = '';
                }}
                title="批量设置优先级"
                aria-label="批量设置优先级"
              >
                <option value="">批量优先级…</option>
                {PRIORITY_OPTIONS.map((value) => (
                  <option key={value} value={value}>{TASK_PRIORITY_LABELS[value]}</option>
                ))}
              </select>
              <select
                className="ldm-select pager-select"
                value=""
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => {
                  if (!e.target.value) return;
                  runBatch({ category: e.target.value as Category }, `分类=${CATEGORY_LABELS[e.target.value as Category]}`);
                  e.target.value = '';
                }}
                title="批量设置分类"
                aria-label="批量设置分类"
              >
                <option value="">批量分类…</option>
                {(Object.keys(CATEGORY_LABELS) as Category[]).map((value) => (
                  <option key={value} value={value}>{CATEGORY_LABELS[value]}</option>
                ))}
              </select>
              <input
                className="ldm-input"
                style={{ height: 28, width: 170, fontSize: 12 }}
                placeholder="批量保存目录（仅排队）"
                value={batchDir}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setBatchDir(e.target.value)}
              />
              <AppButton
                variant="quiet"
                size="sm"
                disabled={!batchDir.trim()}
                onClick={() => {
                  runBatch({ saveDir: batchDir.trim() }, `保存目录=${batchDir.trim()}`);
                  setBatchDir('');
                }}
              >
                应用目录
              </AppButton>
              {batchMsg && <span className="ldm-hint">{batchMsg}</span>}
            </span>
          )}
        </div>

        <div className="list-head">
          <input
            ref={headerCheckbox}
            type="checkbox"
            className="ldm-checkbox"
            checked={allSelected}
            onChange={() => {
              if (allSelected) onClearSelection();
              else onSelectAll();
            }}
            title={tr('全选 / 取消全选')}
            aria-label={tr('全选')}
          />
          <span>{tr('任务')}</span>
          <span>{tr('进度')}</span>
          <span>{tr('状态')}</span>
        </div>

        <div
          className={`list-body${virtualized ? ' is-virtual' : ''}`}
          ref={listBodyRef}
          onScroll={(event) => {
            if (!virtualized) return;
            setVirtualScrollTop(event.currentTarget.scrollTop);
          }}
        >
          {virtualized && virtualWindow.top > 0 && (
            <div className="v-spacer" aria-hidden="true" style={{ height: virtualWindow.top }} />
          )}
          {tasks.length === 0 && (
            <div className="empty">
              <span className="empty-icon" aria-hidden="true">
                <Icon name={query.trim() ? 'search' : 'download'} size={30} />
              </span>
              <span className="empty-title">
                {query.trim() ? tr('没有匹配的任务，换个关键词试试') : tr('点击「添加」粘贴链接开始下载')}
              </span>
              <span className="empty-sub">
                {query.trim()
                  ? tr('可以尝试更短的关键词，或清空搜索框查看全部任务。')
                  : tr('支持普通链接、视频平台链接、磁力链接与 .torrent 文件。')}
              </span>
            </div>
          )}

          <AnimatePresence initial={false}>
            {renderTasks.map((t) => {
              const pct = percent(t.doneBytes, t.totalBytes, t.status);
              const selected = selectedIds.includes(t.id);
              const priority = t.priority ?? 1;
              const active = t.status === 'downloading' || t.status === 'merging';
              const fillStyle = {
                '--progress': Math.max(0, Math.min(1, pct / 100)),
              } as CSSProperties;

              return (
                <motion.div
                  key={t.id}
                  layout="position"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.985 }}
                  transition={{ duration: 0.18, ease: EASE_OUT, layout: SPRING_SOFT }}
                  role="button"
                  tabIndex={0}
                  className={`row task-row${selected ? ' is-selected' : ''}`}
                  data-status={t.status}
                  draggable={t.status === 'queued' && Boolean(onReorderQueue)}
                  onDragStart={(event) => {
                    const e = event as unknown as DragEvent<HTMLDivElement>;
                    dragIdRef.current = t.id;
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', t.id);
                  }}
                  onDragOver={(event) => {
                    const e = event as unknown as DragEvent<HTMLDivElement>;
                    if (t.status === 'queued' && dragIdRef.current && dragIdRef.current !== t.id) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                    }
                  }}
                  onDrop={(event) => {
                    const e = event as unknown as DragEvent<HTMLDivElement>;
                    const dragged = dragIdRef.current || e.dataTransfer.getData('text/plain');
                    dragIdRef.current = null;
                    if (dragged && dragged !== t.id && t.status === 'queued') {
                      e.preventDefault();
                      onReorderQueue?.(dragged, t.id);
                    }
                  }}
                  onDragEnd={() => {
                    dragIdRef.current = null;
                  }}
                  onClick={(e) => onSelect(t.id, e.ctrlKey || e.metaKey)}
                  onDoubleClick={() => onOpenDetail(t.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') onOpenDetail(t.id);
                    if (e.key === ' ') {
                      e.preventDefault();
                      onSelect(t.id, true);
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!selected) onSelect(t.id, false);
                    setMenu({ x: e.clientX, y: e.clientY, task: t });
                  }}
                >
                  <input
                    type="checkbox"
                    className="ldm-checkbox row-check"
                    checked={selected}
                    onClick={(e) => e.stopPropagation()}
                    onChange={() => onSelect(t.id, true)}
                    aria-label={`选择 ${t.filename}`}
                  />
                  <div className="row-main">
                    <div className="name">{t.filename}</div>
                    <div className="meta mono">
                      {(t.category === 'torrent' || t.mediaKind === 'magnet') &&
                      t.status === 'downloading' &&
                      t.totalBytes <= 0
                        ? tr('获取磁力节点/元数据中…（若长时间无速度，资源可能无做种）')
                        : `${pct.toFixed(1)}%${active ? ` · ${formatSpeed(t.speedBps)}` : ''}`}
                      {t.status === 'downloading' && t.totalBytes > 0 && t.etaSeconds != null
                        ? ` · ${tr('剩余')} ${formatEta(t.etaSeconds)}`
                        : ''}
                      {t.effectiveConnections && t.effectiveConnections > 0
                        ? ` · ${tr('连接')} ${t.effectiveConnections}`
                        : ''}
                      {priority !== 1 ? ` · ${tr('优先级')} ${tr(TASK_PRIORITY_LABELS[priority])}` : ''}
                      {t.status === 'queued' && t.scheduledAt && Date.parse(t.scheduledAt) > Date.now()
                        ? ` · ${tr('定时')} ${formatScheduled(t.scheduledAt)}`
                        : ''}
                      {t.checksumStatus === 'passed' ? ` · ${tr('校验通过')}` : ''}
                      {t.checksumStatus === 'mismatch' ? ` · ${tr('校验不匹配')}` : ''}
                      {t.checksumStatus === 'error' ? ` · ${tr('校验出错')}` : ''}
                      {t.checksumFiles != null ? ` · ${tr('校验清单')} ${t.checksumFiles} ${tr('个文件')}` : ''}
                    </div>
                  </div>
                  <div className="row-progress">
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        data-done={t.status === 'completed' ? 'true' : 'false'}
                        data-active={active ? 'true' : 'false'}
                        style={fillStyle}
                      />
                    </div>
                  </div>
                  <div className="cell">
                    <span className="status-pill" data-status={t.status}>
                      {tr(STATUS_LABELS[t.status] || t.status)}
                    </span>
                  </div>
                </motion.div>
              );
            })}
          </AnimatePresence>
          {virtualized && virtualWindow.bottom > 0 && (
            <div className="v-spacer" aria-hidden="true" style={{ height: virtualWindow.bottom }} />
          )}
        </div>

        {menu && (() => {
          const targetIds = selectedIds.includes(menu.task.id)
            ? tasks.filter((t) => selectedIds.includes(t.id)).map((t) => t.id)
            : [menu.task.id];
          const currentPriority = menu.task.priority ?? 1;
          return (
            <div
              className="ctx-menu glass-chrome"
              style={{
                left: Math.max(8, Math.min(menu.x, window.innerWidth - 200)),
                top: Math.max(8, Math.min(menu.y, window.innerHeight - 300)),
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="ctx-item"
                onClick={() => {
                  onOpenDetail(menu.task.id);
                  closeMenu();
                }}
              >
                <Icon name="list" size={14} />
                {tr('打开详情')}
              </button>
              <button
                type="button"
                className="ctx-item"
                disabled={!onRevealInFolder}
                onClick={() => {
                  onRevealInFolder?.(menu.task);
                  closeMenu();
                }}
              >
                <Icon name="folderOpen" size={14} />
                {tr('在资源管理器中显示')}
              </button>
              <button
                type="button"
                className="ctx-item"
                disabled={!onOpenFile || menu.task.status !== 'completed'}
                onClick={() => {
                  onOpenFile?.(menu.task);
                  closeMenu();
                }}
              >
                <Icon name="download" size={14} />
                {tr('打开文件')}
              </button>
              {menu.task.status === 'queued' && onMoveQueue && (
                <>
                  <div className="ctx-divider" />
                  <div className="ctx-label">{tr('队列顺序（也可在列表中拖拽）')}</div>
                  <button
                    type="button"
                    className="ctx-item"
                    onClick={() => {
                      onMoveQueue(menu.task.id, 'up');
                      closeMenu();
                    }}
                  >
                    <Icon name="chevronLeft" size={14} />
                    {tr('上移')}
                  </button>
                  <button
                    type="button"
                    className="ctx-item"
                    onClick={() => {
                      onMoveQueue(menu.task.id, 'down');
                      closeMenu();
                    }}
                  >
                    <Icon name="chevronRight" size={14} />
                    {tr('下移')}
                  </button>
                </>
              )}
              {onSetPriority && (
                <>
                  <div className="ctx-divider" />
                  <div className="ctx-label">{tr('优先级')}</div>
                  {PRIORITY_OPTIONS.map((value) => (
                    <button
                      key={value}
                      type="button"
                      className="ctx-item"
                      onClick={() => {
                        onSetPriority(menu.task.id, value);
                        closeMenu();
                      }}
                    >
                      {tr(TASK_PRIORITY_LABELS[value])}
                      {currentPriority === value ? <Icon name="check" size={14} className="ctx-check" /> : null}
                    </button>
                  ))}
                </>
              )}
              {onRequestDelete && (
                <>
                  <div className="ctx-divider" />
                  <button
                    type="button"
                    className="ctx-item is-danger"
                    onClick={() => {
                      onRequestDelete(targetIds);
                      closeMenu();
                    }}
                  >
                    <Icon name="trash" size={14} />
                    {tr('删除任务')}{targetIds.length > 1 ? ` (${targetIds.length})` : ''}…
                  </button>
                </>
              )}
            </div>
          );
        })()}

        {onPageChange && totalCount !== undefined && totalCount > 0 && (
          <div className="list-pager">
            <span>
              {tr('共')} {totalCount} {tr('条')} · {tr('第')} {page}/{pageCount} {tr('页')}
            </span>
            <div className="pager-btns">
              <AppButton
                variant="quiet"
                size="sm"
                icon={<Icon name="chevronLeft" size={14} />}
                disabled={page <= 1}
                onClick={() => onPageChange(page - 1)}
                aria-label={tr('上一页')}
              />
              <AppButton
                variant="quiet"
                size="sm"
                icon={<Icon name="chevronRight" size={14} />}
                disabled={page >= pageCount}
                onClick={() => onPageChange(page + 1)}
                aria-label={tr('下一页')}
              />
              {onPageSizeChange && (
                <select
                  className="ldm-select pager-select"
                  value={pageSize}
                  onChange={(e) => onPageSizeChange(Number(e.target.value))}
                  title={tr('每页数量')}
                >
                  {[50, 100, 200, 500].map((size) => (
                    <option key={size} value={size}>
                      {size} / {tr('页')}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>
        )}
      </Glass>
    </section>
  );
}