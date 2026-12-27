import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MotionConfig, motion } from 'motion/react';
import { Sidebar } from './components/Sidebar';
import { Toolbar } from './components/Toolbar';
import { TaskList } from './components/TaskList';
import { StatusBar } from './components/StatusBar';
import { TaskDetailDialog } from './components/TaskDetailDialog';
import { AddUrlDialog, extractUrlsFromText } from './components/AddUrlDialog';
import { DeleteConfirmDialog } from './components/DeleteConfirmDialog';
import { SettingsDialog } from './components/SettingsDialog';
import { AboutDialog } from './components/AboutDialog';
import { OnboardingDialog } from './components/OnboardingDialog';
import { SubscriptionsDialog } from './components/SubscriptionsDialog';
import { DuplicatesDialog } from './components/DuplicatesDialog';
import { RulesDialog } from './components/RulesDialog';
import { WorkflowsDialog } from './components/WorkflowsDialog';
import { DiagnosticsDialog } from './components/DiagnosticsDialog';
import { RemotePairDialog } from './components/RemotePairDialog';
import { AmbientBackground } from './components/ui/AmbientBackground';
import { Toast, type NoticeMessage } from './components/ui/Toast';
import { Icon } from './components/ui/Icon';
import { SPRING_SOFT } from './utils/motion';
import { countStatuses, filterTasks, totalSpeed } from './stores/taskStore';
import type {
  AppSettings,
  Category,
  DownloadTask,
  StatusBucket,
  TaskPriority,
} from '@shared/types';
import {
  sortTaskList,
  type SortDirection,
  type TaskSortKey,
} from '@shared/taskQuery';
import { applyAccent, applyReduceTransparency, watchSystemTheme } from './utils/theme';
import type { BatchAddOptions, BatchAddResult, BootstrapPayload, SubscriptionFeed, TrafficSnapshot } from '@shared/ipc';
import { setUiLanguage, t } from './i18n';
import { I18nTree } from './components/I18nTree';

function isPausableStatus(status: DownloadTask['status']): boolean {
  return (
    status === 'downloading' ||
    status === 'probing' ||
    status === 'merging' ||
    status === 'queued'
  );
}

function isResumableStatus(status: DownloadTask['status']): boolean {
  return status === 'paused' || status === 'failed' || status === 'queued' || status === 'cancelled';
}

export default function App() {
  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  const [bucket, setBucket] = useState<StatusBucket>('all');
  const [category, setCategory] = useState<Category | null>(null);
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<TaskSortKey>('created');
  const [sortDirection, setSortDirection] = useState<SortDirection>('desc');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<string[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [addInitialText, setAddInitialText] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(null);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const [extensionStatus, setExtensionStatus] = useState<'unknown' | 'checking' | 'ok' | 'down'>('unknown');
  const [aria2Ok, setAria2Ok] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [dragActive, setDragActive] = useState(false);
  const [notice, setNotice] = useState<NoticeMessage | null>(null);
  const [traffic, setTraffic] = useState<TrafficSnapshot | null>(null);
  const [subscriptions, setSubscriptions] = useState<SubscriptionFeed[]>([]);
  const [subsOpen, setSubsOpen] = useState(false);
  const [dupOpen, setDupOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [workflowsOpen, setWorkflowsOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [settingsPanel, setSettingsPanel] = useState<'general' | 'advanced' | 'system'>('general');
  const noticeTimer = useRef<number | null>(null);

  setUiLanguage(bootstrap?.settings.language ?? 'zh');

  const showNotice = useCallback((text: string, error = false) => {
    setNotice({ id: Date.now(), text, error });
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(null), 5000);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    };
  }, []);

  useEffect(() => {
    return watchSystemTheme(bootstrap?.settings.theme ?? 'follow', bootstrap?.settings.accent ?? 'blue');
  }, [bootstrap?.settings.theme, bootstrap?.settings.accent]);

  useEffect(() => {
    applyReduceTransparency(bootstrap?.settings.reduceTransparency === true);
  }, [bootstrap?.settings.reduceTransparency]);

  useEffect(() => {
    const bridge = window.localdm;
    if (!bridge) {
      setBridgeError('未连接到桌面主进程（请通过 Electron 启动）');
      return;
    }
    let disposed = false;
    void bridge
      .getBootstrap()
      .then((payload) => {
        if (disposed) return;
        setBootstrap(payload);
        if (payload.settings.onboardingDone !== true) setOnboardingOpen(true);
        setAria2Ok(payload.health?.aria2cAvailable !== false);
      })
      .catch((error: unknown) => {
        if (!disposed) setBridgeError(error instanceof Error ? error.message : String(error));
      });
    void bridge
      .listTasks()
      .then((list) => {
        if (!disposed) setTasks(list);
      })
      .catch(() => undefined);
    const offTasks = bridge.onTasksUpdated((list) => setTasks(list));
    const offTraffic = bridge.onTrafficUpdated?.((snapshot) => setTraffic(snapshot));
    const offSubs = bridge.onSubscriptionsUpdated?.((feeds) => setSubscriptions(feeds));
    const offUpdateAvailable = bridge.onUpdateAvailable?.((info) => {
      if (info.hasUpdate) showNotice(`${t('发现新版本')} v${info.latestVersion}`);
    });
    void bridge
      .getTraffic?.()
      .then((snapshot) => {
        if (!disposed) setTraffic(snapshot);
      })
      .catch(() => undefined);
    void bridge
      .listSubscriptions?.()
      .then((feeds) => {
        if (!disposed) setSubscriptions(feeds);
      })
      .catch(() => undefined);
    const offMenu = bridge.onMenuAction((action) => {
      if (action === 'add-url') {
        setAddInitialText('');
        setAddOpen(true);
      }
      if (action === 'settings') setSettingsOpen(true);
      if (action === 'about') setAboutOpen(true);
    });
    return () => {
      disposed = true;
      offTasks();
      offTraffic?.();
      offSubs?.();
      offUpdateAvailable?.();
      offMenu();
    };
  }, [showNotice]);

  useEffect(() => {
    const bridge = window.localdm;
    if (!bridge) return;
    let disposed = false;
    const tick = () => {
      setExtensionStatus('checking');
      void bridge.getExtensionStatus().then((st) => {
        if (disposed) return;
        setExtensionStatus(st?.manifestExists ? 'ok' : 'down');
      }).catch(() => {
        if (!disposed) setExtensionStatus('down');
      });
    };
    tick();
    const timer = setInterval(tick, 8000);
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }, []);

  // Drop selection entries for tasks that no longer exist (removed / cleared).
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.length === 0) return prev;
      const ids = new Set(tasks.map((task) => task.id));
      const next = prev.filter((id) => ids.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [tasks]);

  const counts = useMemo(() => countStatuses(tasks), [tasks]);
  const visible = useMemo(
    () => sortTaskList(filterTasks(tasks, bucket, category, query), sortKey, sortDirection),
    [tasks, bucket, category, query, sortKey, sortDirection],
  );
  const pageCount = Math.max(1, Math.ceil(visible.length / pageSize));
  const safePage = Math.min(page, pageCount);
  const pagedVisible = useMemo(
    () => visible.slice((safePage - 1) * pageSize, safePage * pageSize),
    [visible, safePage, pageSize],
  );
  useEffect(() => {
    setPage(1);
  }, [bucket, category, query, sortKey, sortDirection, pageSize]);
  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);

  const speed = useMemo(() => totalSpeed(tasks), [tasks]);
  const selectedTasks = useMemo(
    () => tasks.filter((task) => selectedIds.includes(task.id)),
    [tasks, selectedIds],
  );
  const detail = tasks.find((task) => task.id === detailId) ?? null;
  const canPauseAll = useMemo(() => tasks.some((task) => isPausableStatus(task.status)), [tasks]);
  const canResumeAll = useMemo(() => tasks.some((task) => isResumableStatus(task.status)), [tasks]);
  const canClearFailed = useMemo(() => tasks.some((task) => task.status === 'failed'), [tasks]);
  const canClearFinished = useMemo(() => tasks.some((task) => task.status === 'completed'), [tasks]);

  const refreshTasks = useCallback(async () => {
    const list = await window.localdm?.listTasks();
    if (list) setTasks(list);
  }, []);

  const markOnboardingDone = useCallback(async () => {
    const bridge = window.localdm;
    if (!bridge || !bootstrap || bootstrap.settings.onboardingDone === true) return;
    await bridge.saveSettings({ onboardingDone: true });
    setBootstrap((prev) =>
      prev ? { ...prev, settings: { ...prev.settings, onboardingDone: true } } : prev,
    );
    setOnboardingOpen(false);
  }, [bootstrap]);

  const handleToggleSelect = useCallback((id: string, toggle: boolean) => {
    setSelectedIds((prev) => {
      if (toggle) {
        return prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
      }
      if (prev.length === 1 && prev[0] === id) return prev;
      return [id];
    });
  }, []);

  /**
   * Add one or many URLs. Duplicate handling follows the explicit override (single-link prompt)
   * or the saved duplicatePolicy; in batch "ask" mode duplicates are skipped and reported.
   */
  const handleAddUrls = useCallback(
    async (
      urls: string[],
      options?: BatchAddOptions,
      actionOverride?: 'copy' | 'overwrite' | 'skip',
    ): Promise<BatchAddResult> => {
      const bridge = window.localdm;
      if (!bridge) throw new Error('桌面桥未就绪');
      const policy = actionOverride ?? bootstrap?.settings.duplicatePolicy ?? 'ask';
      const result: BatchAddResult = { added: 0, skipped: 0, overwritten: 0, errors: [] };
      for (const url of urls) {
        try {
          if (policy === 'skip' || policy === 'ask') {
            const dup = await bridge.checkDuplicate(url);
            if (dup.active.length || dup.completed.length) {
              result.skipped += 1;
              continue;
            }
          }
          const overwrite = policy === 'overwrite';
          await bridge.addTaskUrl(url, {
            ...options,
            duplicateAction: overwrite ? 'overwrite' : 'copy',
          });
          if (overwrite) result.overwritten += 1;
          else result.added += 1;
        } catch (error: unknown) {
          result.errors.push({ url, error: error instanceof Error ? error.message : String(error) });
        }
      }
      await refreshTasks();
      await markOnboardingDone();
      return result;
    },
    [bootstrap?.settings.duplicatePolicy, markOnboardingDone, refreshTasks],
  );

  const handleDrop = useCallback(
    async (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setDragActive(false);
      const bridge = window.localdm;
      if (!bridge) return;
      const files = Array.from(e.dataTransfer.files || []);
      const torrents = files.filter((f) => /\.torrent$/i.test(f.name));
      const text = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain') || '';
      const urls = extractUrlsFromText(text);
      if (urls.length > 0) {
        setAddInitialText(urls.join('\n'));
        setAddOpen(true);
      }
      if (torrents.length > 0) {
        const errors: string[] = [];
        let ok = 0;
        for (const file of torrents) {
          try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            await bridge.addTorrentFile(file.name, bytes, {});
            ok += 1;
          } catch (error: unknown) {
            errors.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        await refreshTasks();
        await markOnboardingDone();
        if (errors.length) showNotice(`${t('已添加')} ${ok} · ${errors.slice(0, 2).join('; ')}`, true);
        else if (ok > 0) showNotice(`${t('已添加种子')} ${ok}`);
      }
    },
    [markOnboardingDone, refreshTasks, showNotice],
  );

  const handleSaveSettings = useCallback(
    async (partial: Partial<AppSettings>) => {
      const bridge = window.localdm;
      if (!bridge) throw new Error('桌面桥未就绪');
      await bridge.saveSettings(partial);
      applyAccent((partial.accent as AppSettings['accent']) || bootstrap?.settings.accent || 'blue');
      if (partial.reduceTransparency !== undefined) {
        applyReduceTransparency(partial.reduceTransparency);
      }
      const payload = await bridge.getBootstrap();
      setBootstrap(payload);
      setAria2Ok(payload.health?.aria2cAvailable !== false);
      await refreshTasks();
    },
    [refreshTasks, bootstrap?.settings.accent],
  );

  const handleSetPriority = useCallback(
    async (id: string, priority: TaskPriority) => {
      const bridge = window.localdm;
      if (!bridge) return;
      await bridge.setTaskPriority(id, priority).catch(() => undefined);
      await refreshTasks();
    },
    [refreshTasks],
  );

  const confirmDelete = useCallback(
    async (deleteFiles: boolean) => {
      const ids = deleteTargets;
      const bridge = window.localdm;
      if (!ids || ids.length === 0 || !bridge) return;
      setDeleting(true);
      try {
        for (const id of ids) {
          await bridge.removeTask(id, deleteFiles);
        }
        setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
        await refreshTasks();
      } finally {
        setDeleting(false);
        setDeleteTargets(null);
      }
    },
    [deleteTargets, refreshTasks],
  );

  const deleteCompletedCount = useMemo(() => {
    if (!deleteTargets) return 0;
    return tasks.filter((task) => deleteTargets.includes(task.id) && task.status === 'completed')
      .length;
  }, [tasks, deleteTargets]);

  return (
    <I18nTree>
      <MotionConfig reducedMotion="user">
        <div
          className={`app-shell${dragActive ? ' is-dragover' : ''}`}
          onDragOver={(e) => {
            if (Array.from(e.dataTransfer.types || []).some((type) => type === 'Files' || type === 'text/plain' || type === 'text/uri-list')) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
              setDragActive(true);
            }
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragActive(false);
          }}
          onDrop={(e) => void handleDrop(e)}
        >
          <AmbientBackground />
          <div className="app-frame">
      <Toolbar
        onAdd={() => {
          setAddInitialText('');
          setAddOpen(true);
        }}
        onPause={() => {
          const pausable = selectedTasks.filter((task) => isPausableStatus(task.status));
          if (pausable.length === 0) return;
          void Promise.all(pausable.map((task) => window.localdm?.pauseTask(task.id))).then(() =>
            refreshTasks(),
          );
        }}
        onResume={() => {
          const resumable = selectedTasks.filter((task) => isResumableStatus(task.status));
          if (resumable.length === 0) return;
          void Promise.all(resumable.map((task) => window.localdm?.resumeTask(task.id))).then(() =>
            refreshTasks(),
          );
        }}
        onPauseAll={() => {
          void window.localdm?.pauseAllTasks().then(() => refreshTasks());
        }}
        onResumeAll={() => {
          void window.localdm?.resumeAllTasks().then(() => refreshTasks());
        }}
        onClearFinished={() => {
          void window.localdm?.clearFinishedTasks().then(() => refreshTasks());
        }}
        onClearFailed={() => {
          void window.localdm?.clearFailedTasks().then(() => refreshTasks());
        }}
        onDeleteSelected={() => {
          if (selectedTasks.length > 0) setDeleteTargets(selectedTasks.map((task) => task.id));
        }}
        canPause={selectedTasks.some((task) => isPausableStatus(task.status))}
        canResume={selectedTasks.some((task) => isResumableStatus(task.status))}
        canDelete={selectedTasks.length > 0}
        selectedCount={selectedTasks.length}
        canPauseAll={canPauseAll}
        canResumeAll={canResumeAll}
        canClearFailed={canClearFailed}
        canClearFinished={canClearFinished}
        onOpenSettings={() => {
          setSettingsPanel('general');
          setSettingsOpen(true);
        }}
        onOpenAbout={() => setAboutOpen(true)}
      />
      <div className="app-body">
        <Sidebar
          bucket={bucket}
          category={category}
          counts={counts}
          onBucket={setBucket}
          onCategory={setCategory}
          onOpenSubscriptions={() => setSubsOpen(true)}
          onOpenDuplicates={() => setDupOpen(true)}
          onOpenRules={() => {
            setSettingsPanel('general');
            setRulesOpen(true);
          }}
          onOpenWorkflows={() => setWorkflowsOpen(true)}
          onOpenDiagnostics={() => setDiagnosticsOpen(true)}
          onOpenRemote={() => setRemoteOpen(true)}
        />
        <TaskList
          tasks={pagedVisible}
          selectedIds={selectedIds}
          query={query}
          onQueryChange={setQuery}
          sortKey={sortKey}
          sortDirection={sortDirection}
          onSortKeyChange={setSortKey}
          onToggleSortDirection={() =>
            setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'))
          }
          onSelect={handleToggleSelect}
          onSelectAll={() => {
            setSelectedIds((prev) => {
              const merged = new Set(prev);
              for (const task of pagedVisible) merged.add(task.id);
              return [...merged];
            });
          }}
          onClearSelection={() => setSelectedIds([])}
          onOpenDetail={setDetailId}
          onRevealInFolder={(task) => {
            void window.localdm?.showItemInFolder(task.savePath);
          }}
          onOpenFile={(task) => {
            void window.localdm?.openPath(task.savePath);
          }}
          onSetPriority={(id, priority) => {
            void handleSetPriority(id, priority);
          }}
          onMoveQueue={(id, direction) => {
            void window.localdm?.moveTaskInQueue(id, direction).then(() => refreshTasks());
          }}
          onReorderQueue={(id, targetId) => {
            void window.localdm?.reorderQueueTask(id, targetId).then(() => refreshTasks());
          }}
          onBatchUpdate={async (ids, patch) => {
            const result = await window.localdm?.batchUpdateTasks(ids, patch);
            await refreshTasks();
            return result;
          }}
          onRequestDelete={(ids) => setDeleteTargets(ids)}
          page={safePage}
          pageCount={pageCount}
          totalCount={visible.length}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      </div>
      <StatusBar
        taskCount={visible.length}
        totalSpeed={speed}
        extensionStatus={extensionStatus}
        downloadMode={bootstrap?.settings.downloadMode || 'adaptive'}
        traffic={traffic}
        onOpenAbout={() => setAboutOpen(true)}
        downloadDir={
          bootstrap
            ? `${bootstrap.settings.downloadDir} · ${t('队列')} ${bootstrap.settings.maxConcurrentTasks} · ${t('连接')} ${bootstrap.settings.maxConnections}`
            : bridgeError || t('（未连接桌面端）')
        }
      />
      {detail && (
        <TaskDetailDialog
          task={detail}
          speedSamples={traffic?.taskSamples?.[detail.id] ?? []}
          onClose={() => setDetailId(null)}
          onPause={() => void window.localdm?.pauseTask(detail.id)}
          onCancel={() => void window.localdm?.cancelTask(detail.id)}
          onRetryNow={async (taskId) => {
            await window.localdm?.retryTask(taskId);
            await refreshTasks();
          }}
          onSetSpeedLimit={async (taskId, limitBps) => {
            const bridge = window.localdm;
            if (!bridge) throw new Error('桌面桥未就绪');
            await bridge.setTaskSpeedLimit(taskId, limitBps);
            await refreshTasks();
          }}
          onSetMediaQuality={async (taskId, quality) => {
            const bridge = window.localdm;
            if (!bridge) throw new Error('桌面桥未就绪');
            await bridge.setTaskMediaQuality(taskId, quality);
            await refreshTasks();
          }}
          onOpenFile={(task) => {
            void window.localdm?.openPath(task.savePath);
          }}
          onOpenFolder={(task) => {
            void window.localdm?.showItemInFolder(task.savePath);
          }}
          onResume={(task) => {
            void window.localdm?.resumeTask(task.id).then(() => refreshTasks());
          }}
          onCopyError={(text) => {
            void window.localdm?.copyText(text);
          }}
          onCopyText={(text) => {
            void window.localdm?.copyText(text);
          }}
          onOpenTaskLog={(task) => {
            const dir = bootstrap?.about.userDataDir;
            if (dir) void window.localdm?.openPath(`${dir}\\logs\\tasks\\${task.id}.log`);
          }}
          proxyConfigured={Boolean(bootstrap?.settings.httpProxy)}
          onRepairTask={async (taskId, action) => {
            try {
              await window.localdm?.repairTask(taskId, action);
              await refreshTasks();
              showNotice(t('已执行修复并重新排队'));
            } catch (error: unknown) {
              showNotice(error instanceof Error ? error.message : String(error), true);
            }
          }}
          onNavigateDiagnostic={(action) => {
            if (action === 'open_download_dir') {
              if (bootstrap?.settings.downloadDir) void window.localdm?.openPath(bootstrap.settings.downloadDir);
              return;
            }
            setDetailId(null);
            setSettingsPanel('advanced');
            setSettingsOpen(true);
          }}
          onCancelPostProcess={async (taskId) => {
            try {
              await window.localdm?.cancelPostProcess(taskId);
              await refreshTasks();
            } catch (error: unknown) {
              showNotice(error instanceof Error ? error.message : String(error), true);
            }
          }}
          onRetryPostProcess={async (taskId) => {
            try {
              await window.localdm?.retryPostProcess(taskId);
              await refreshTasks();
              showNotice(t('已重新开始后处理'));
            } catch (error: unknown) {
              showNotice(error instanceof Error ? error.message : String(error), true);
            }
          }}
        />
      )}
      {deleteTargets && deleteTargets.length > 0 && (
        <DeleteConfirmDialog
          count={deleteTargets.length}
          completedCount={deleteCompletedCount}
          busy={deleting}
          onCancel={() => {
            if (!deleting) setDeleteTargets(null);
          }}
          onConfirm={(deleteFiles) => {
            void confirmDelete(deleteFiles);
          }}
        />
      )}
      {addOpen && (
        <AddUrlDialog
          askVideoQuality={bootstrap?.settings.askVideoQuality}
          defaultSaveDir={bootstrap?.settings.downloadDir}
          aria2Available={aria2Ok}
          duplicatePolicy={bootstrap?.settings.duplicatePolicy || 'ask'}
          initialText={addInitialText}
          onClose={() => {
            setAddOpen(false);
            setAddInitialText('');
          }}
          onSubmit={(urls, options, action) => handleAddUrls(urls, options, action)}
          onProbeFormats={(url) => window.localdm?.probeMediaFormats(url) ?? Promise.resolve(null)}
          onProbePlaylist={(url) => window.localdm?.probePlaylist?.(url) ?? Promise.resolve(null)}
          onChooseDirectory={() => window.localdm?.chooseDirectory() ?? Promise.resolve(null)}
          onCheckDuplicate={(url) =>
            window.localdm?.checkDuplicate(url) ?? Promise.resolve({ active: [], completed: [] })
          }
        />
      )}
      {settingsOpen && bootstrap && (
        <SettingsDialog
          settings={bootstrap.settings}
          initialPanel={settingsPanel}
          extensionConnected={extensionStatus === 'ok'}
          extensionHint={bootstrap.about?.extensionPath}
          onOpenLogs={() => {
            void window.localdm?.openPath(`${bootstrap.about.userDataDir}\\logs`);
          }}
          onChooseDirectory={() => window.localdm?.chooseDirectory() ?? Promise.resolve(null)}
          onExportSettings={() => window.localdm?.exportSettings() ?? Promise.resolve(null)}
          onImportSettings={() => window.localdm?.importSettings() ?? Promise.resolve(null)}
          onResetSettings={() => window.localdm?.resetSettings() ?? Promise.resolve(null)}
          onExportDiagnostics={() => window.localdm?.exportDiagnostics() ?? Promise.resolve(null)}
          onTestProxy={(proxyUrl) =>
            window.localdm?.testProxy(proxyUrl) ?? Promise.resolve({ ok: false, error: '桌面桥未就绪' })
          }
          onResetApiToken={async () => {
            const token = (await window.localdm?.resetApiToken()) ?? '';
            if (token) {
              setBootstrap((prev) => (prev ? { ...prev, apiToken: token } : prev));
            }
            return token;
          }}
          onExportTasks={() => window.localdm?.exportTasks() ?? Promise.resolve(null)}
          onImportTasks={async () => {
            const res = (await window.localdm?.importTasks()) ?? null;
            if (res) await refreshTasks();
            return res;
          }}
          onSettingsReplaced={(next) => {
            setBootstrap((prev) => (prev ? { ...prev, settings: next } : prev));
            void refreshTasks();
          }}
          onClose={() => setSettingsOpen(false)}
          onSave={handleSaveSettings}
        />
      )}
      {aboutOpen && bootstrap && (
        <AboutDialog
          about={bootstrap.about}
          appName={bootstrap.appName}
          apiToken={bootstrap.apiToken}
          updateChannel={bootstrap.settings.updateChannel || 'stable'}
          onOpenLogs={() => {
            void window.localdm?.openPath(`${bootstrap.about.userDataDir}\\logs`);
          }}
          onClose={() => setAboutOpen(false)}
        />
      )}
      {subsOpen && (
        <SubscriptionsDialog
          feeds={subscriptions}
          onClose={() => setSubsOpen(false)}
          onFeedsChanged={setSubscriptions}
          onTasksChanged={() => void refreshTasks()}
        />
      )}
      {dupOpen && <DuplicatesDialog onClose={() => setDupOpen(false)} />}
      {rulesOpen && <RulesDialog onClose={() => setRulesOpen(false)} />}
      {workflowsOpen && (
        <WorkflowsDialog
          onClose={() => {
            setWorkflowsOpen(false);
            void refreshTasks();
          }}
          onShowNotice={showNotice}
        />
      )}
      {diagnosticsOpen && (
        <DiagnosticsDialog
          onClose={() => setDiagnosticsOpen(false)}
          onOpenSettings={() => {
            setDiagnosticsOpen(false);
            setSettingsPanel('system');
            setSettingsOpen(true);
          }}
          onOpenDownloadDir={() => {
            if (bootstrap?.settings.downloadDir) void window.localdm?.openPath(bootstrap.settings.downloadDir);
          }}
          onShowNotice={showNotice}
        />
      )}
      {remoteOpen && <RemotePairDialog onClose={() => setRemoteOpen(false)} onShowNotice={showNotice} />}
      {onboardingOpen && bootstrap && (
        <OnboardingDialog
          downloadDir={bootstrap.settings.downloadDir}
          extensionPath={bootstrap.about?.extensionPath}
          onOpenAdd={() => {
            setOnboardingOpen(false);
            setAddOpen(true);
          }}
          onOpenSettings={() => {
            setOnboardingOpen(false);
            setSettingsOpen(true);
          }}
          onDismiss={() => {
            setOnboardingOpen(false);
            void window.localdm?.saveSettings({ onboardingDone: true }).then((s) => {
              setBootstrap((prev) => (prev ? { ...prev, settings: s } : prev));
            });
          }}
        />
      )}
      {dragActive && (
        <div className="drop-overlay" aria-hidden="true">
          <motion.div
            className="drop-box glass-chrome"
            initial={{ opacity: 0, y: 8, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={SPRING_SOFT}
          >
            <span className="drop-icon">
              <Icon name="download" size={26} />
            </span>
            <div className="drop-title">{t('松开以添加')}</div>
            <div className="drop-sub">{t('支持链接文本、多条链接与 .torrent 文件')}</div>
          </motion.div>
        </div>
      )}
      <Toast notice={notice} />
          </div>
        </div>
      </MotionConfig>
    </I18nTree>
  );
}