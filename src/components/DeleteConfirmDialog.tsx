import { useEffect, useRef, useState } from 'react';
import { Dialog } from 'glisse';
import { t } from '../i18n';
import { AppButton } from './ui/AppButton';
import { Icon } from './ui/Icon';

interface Props {
  count: number;
  completedCount: number;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: (deleteFiles: boolean) => void;
}

/** Confirmation dialog shown before deleting one or more tasks. */
export function DeleteConfirmDialog({ count, completedCount, busy, onCancel, onConfirm }: Props) {
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [open, setOpen] = useState(true);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const requestCancel = () => {
    if (busy) return;
    setOpen(false);
    timerRef.current = window.setTimeout(onCancel, 200);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) requestCancel();
      }}
      dismissible={!busy}
      title={t('删除任务')}
      description={
        <>
          {t('将删除选中的')} {count} {t('个任务记录')}
          {completedCount > 0 ? `，${t('其中已完成')} ${completedCount} ${t('个')}` : ''}
        </>
      }
      className="ldm-dialog"
      actions={
        <>
          <AppButton variant="glass" size="md" onClick={requestCancel} disabled={busy}>
            {t('取消')}
          </AppButton>
          <AppButton
            variant="danger"
            size="md"
            loading={busy}
            onClick={() => onConfirm(deleteFiles && completedCount > 0)}
          >
            {busy ? t('删除中…') : t('确认删除')}
          </AppButton>
        </>
      }
    >
      <div className="delete-options">
        <label className="check-line">
          <input
            type="checkbox"
            className="ldm-checkbox"
            checked={deleteFiles}
            disabled={completedCount === 0 || busy}
            onChange={(e) => setDeleteFiles(e.target.checked)}
          />
          <span>{t('同时删除已下载的本地文件（不可恢复）')}</span>
        </label>
        {completedCount === 0 && (
          <div className="hint-line">
            <Icon name="info" size={14} />
            <span>{t('选中的任务尚未完成，没有可删除的成品文件。')}</span>
          </div>
        )}
      </div>
    </Dialog>
  );
}