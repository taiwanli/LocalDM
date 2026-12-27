import type { Category, StatusBucket, StatusCounters } from '@shared/types';
import { CATEGORY_LABELS } from '@shared/types';
import { Glass } from 'glisse';
import { motion } from 'motion/react';
import { t } from '../i18n';
import { SPRING_SNAPPY } from '../utils/motion';
import { Icon, type IconName } from './ui/Icon';

interface Props {
  bucket: StatusBucket;
  category: Category | null;
  counts: StatusCounters;
  onBucket: (b: StatusBucket) => void;
  onCategory: (c: Category | null) => void;
  onOpenSubscriptions?: () => void;
  onOpenDuplicates?: () => void;
  onOpenRules?: () => void;
  onOpenWorkflows?: () => void;
  onOpenDiagnostics?: () => void;
  onOpenRemote?: () => void;
}

const BUCKETS: { id: StatusBucket; label: string; icon: IconName }[] = [
  { id: 'all', label: '所有下载', icon: 'layers' },
  { id: 'active', label: '正在下载', icon: 'download' },
  { id: 'completed', label: '已完成', icon: 'checkCheck' },
];

const CATEGORY_ICONS: Record<Category, IconName> = {
  video: 'video',
  music: 'music',
  program: 'code',
  archive: 'archive',
  document: 'doc',
  model: 'cube',
  torrent: 'magnet',
  other: 'folder',
};

export function Sidebar({
  bucket,
  category,
  counts,
  onBucket,
  onCategory,
  onOpenSubscriptions,
  onOpenDuplicates,
  onOpenRules,
  onOpenWorkflows,
  onOpenDiagnostics,
  onOpenRemote,
}: Props) {
  return (
    <aside className="sidebar-slot">
      <Glass className="sidebar">
        <div className="section-label">{t('类别')}</div>
        {BUCKETS.map((b) => {
          const active = bucket === b.id && !category;
          return (
            <button
              key={b.id}
              type="button"
              className={`side-item${active ? ' is-active' : ''}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                onBucket(b.id);
                onCategory(null);
              }}
            >
              {active && (
                <motion.span
                  layoutId="sidebar-active-pill"
                  className="side-active"
                  transition={SPRING_SNAPPY}
                />
              )}
              <Icon name={b.icon} size={16} className="side-icon" />
              <span className="side-label">{t(b.label)}</span>
              <span className="count mono">{counts[b.id]}</span>
            </button>
          );
        })}

        <div className="section-label">{t('分类')}</div>
        {(Object.keys(CATEGORY_LABELS) as Category[]).map((c) => {
          const active = category === c;
          return (
            <button
              key={c}
              type="button"
              className={`side-item${active ? ' is-active' : ''}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => {
                onCategory(category === c ? null : c);
                onBucket('all');
              }}
            >
              {active && (
                <motion.span
                  layoutId="sidebar-active-pill"
                  className="side-active"
                  transition={SPRING_SNAPPY}
                />
              )}
              <Icon name={CATEGORY_ICONS[c]} size={16} className="side-icon" />
              <span className="side-label">{t(CATEGORY_LABELS[c])}</span>
              <span className="count mono">{counts.byCategory[c] ?? 0}</span>
            </button>
          );
        })}

        {(onOpenSubscriptions || onOpenDuplicates || onOpenRules || onOpenWorkflows || onOpenDiagnostics || onOpenRemote) && (
          <>
            <div className="section-label">{t('工具')}</div>
            {onOpenRules && (
              <button type="button" className="side-item" onClick={onOpenRules}>
                <Icon name="sparkles" size={16} className="side-icon" />
                <span className="side-label">{t('下载规则')}</span>
              </button>
            )}
            {onOpenWorkflows && (
              <button type="button" className="side-item" onClick={onOpenWorkflows}>
                <Icon name="refresh" size={16} className="side-icon" />
                <span className="side-label">{t('自动化工作流')}</span>
              </button>
            )}
            {onOpenSubscriptions && (
              <button type="button" className="side-item" onClick={onOpenSubscriptions}>
                <Icon name="rss" size={16} className="side-icon" />
                <span className="side-label">{t('RSS 订阅')}</span>
              </button>
            )}
            {onOpenDuplicates && (
              <button type="button" className="side-item" onClick={onOpenDuplicates}>
                <Icon name="duplicate" size={16} className="side-icon" />
                <span className="side-label">{t('重复文件清理')}</span>
              </button>
            )}
            {onOpenDiagnostics && (
              <button type="button" className="side-item" onClick={onOpenDiagnostics}>
                <Icon name="alert" size={16} className="side-icon" />
                <span className="side-label">{t('下载诊断中心')}</span>
              </button>
            )}
            {onOpenRemote && (
              <button type="button" className="side-item" onClick={onOpenRemote}>
                <Icon name="layers" size={16} className="side-icon" />
                <span className="side-label">{t('手机扫码配对')}</span>
              </button>
            )}
          </>
        )}
      </Glass>
    </aside>
  );
}