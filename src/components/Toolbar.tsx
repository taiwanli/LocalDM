import { t } from '../i18n';
import { AppButton } from './ui/AppButton';
import { Icon } from './ui/Icon';

interface Props {
  onAdd: () => void;
  onPause: () => void;
  onResume: () => void;
  onPauseAll: () => void;
  onResumeAll: () => void;
  onClearFinished: () => void;
  onClearFailed: () => void;
  onDeleteSelected: () => void;
  onOpenSettings: () => void;
  onOpenAbout: () => void;
  canPause: boolean;
  canResume: boolean;
  canDelete: boolean;
  canPauseAll: boolean;
  canResumeAll: boolean;
  canClearFailed: boolean;
  canClearFinished: boolean;
  selectedCount?: number;
}

/** Grouped primary actions: add · single · batch · cleanup · about/settings. */
export function Toolbar({
  onAdd,
  onPause,
  onResume,
  onPauseAll,
  onResumeAll,
  onClearFinished,
  onClearFailed,
  onDeleteSelected,
  onOpenSettings,
  onOpenAbout,
  canPause,
  canResume,
  canDelete,
  canPauseAll,
  canResumeAll,
  canClearFailed,
  canClearFinished,
  selectedCount = 0,
}: Props) {
  return (
    <div className="toolbar glass-chrome" role="toolbar" aria-label={t('任务操作')}>
      <div className="toolbar-group">
        <AppButton variant="primary" size="md" icon={<Icon name="add" size={15} />} onClick={onAdd}>
          {t('添加')}
        </AppButton>
      </div>
      <span className="toolbar-divider" aria-hidden="true" />
      <div className="toolbar-group">
        <AppButton
          variant="glass"
          size="md"
          icon={<Icon name="pause" size={14} />}
          onClick={onPause}
          disabled={!canPause}
        >
          {t('暂停')}
        </AppButton>
        <AppButton
          variant="glass"
          size="md"
          icon={<Icon name="play" size={14} />}
          onClick={onResume}
          disabled={!canResume}
        >
          {t('继续')}
        </AppButton>
      </div>
      <span className="toolbar-divider" aria-hidden="true" />
      <div className="toolbar-group toolbar-quiet-group">
        <AppButton
          variant="quiet"
          size="md"
          icon={<Icon name="pauseAll" size={14} />}
          onClick={onPauseAll}
          disabled={!canPauseAll}
        >
          {t('全部暂停')}
        </AppButton>
        <AppButton
          variant="quiet"
          size="md"
          icon={<Icon name="resumeAll" size={14} />}
          onClick={onResumeAll}
          disabled={!canResumeAll}
        >
          {t('全部恢复')}
        </AppButton>
      </div>
      <span className="toolbar-divider" aria-hidden="true" />
      <div className="toolbar-group toolbar-quiet-group">
        <AppButton
          variant="quiet"
          size="md"
          tone="danger"
          icon={<Icon name="trash" size={14} />}
          disabled={!canDelete}
          onClick={onDeleteSelected}
        >
          {selectedCount > 0 ? `${t('删除选中')} (${selectedCount})` : t('删除选中')}
        </AppButton>
        <AppButton
          variant="quiet"
          size="md"
          onClick={onClearFinished}
          disabled={!canClearFinished}
        >
          {t('清空已完成')}
        </AppButton>
        <AppButton variant="quiet" size="md" onClick={onClearFailed} disabled={!canClearFailed}>
          {t('清空失败')}
        </AppButton>
      </div>
      <div className="toolbar-spacer" />
      <div className="toolbar-group toolbar-quiet-group">
        <AppButton variant="quiet" size="md" icon={<Icon name="info" size={14} />} onClick={onOpenAbout}>
          {t('关于')}
        </AppButton>
        <AppButton
          variant="quiet"
          size="md"
          icon={<Icon name="settings" size={14} />}
          onClick={onOpenSettings}
        >
          {t('设置')}
        </AppButton>
      </div>
    </div>
  );
}