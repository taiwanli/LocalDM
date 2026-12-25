import { useState } from 'react';
import type { DuplicateGroup } from '@shared/ipc';
import { formatBytes } from '../utils/format';
import { t } from '../i18n';
import { DialogShell } from './ui/DialogShell';
import { AppButton } from './ui/AppButton';
import { Icon } from './ui/Icon';

interface Props {
  onClose: () => void;
}

export function DuplicatesDialog({ onClose }: Props) {
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const scan = async (): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const list = await bridge.scanDuplicates();
      setGroups(list);
      if (!list.length) setMessage(t('未发现内容完全相同的重复文件'));
    } catch (err: unknown) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (path: string, checked: boolean): void => {
    setSelected((prev) => (checked ? [...prev, path] : prev.filter((p) => p !== path)));
  };

  const trash = async (): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy || selected.length === 0) return;
    if (!window.confirm(`${t('将以下文件移入回收站')}（${selected.length}）：\n${selected.slice(0, 5).join('\n')}${selected.length > 5 ? '\n…' : ''}`)) {
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const count = await bridge.trashDuplicateFiles(selected);
      setMessage(`${t('已移入回收站')} ${count} ${t('个文件')}`);
      setSelected([]);
      const list = await bridge.scanDuplicates();
      setGroups(list);
    } catch (err: unknown) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const removable = (group: DuplicateGroup): string[] =>
    group.files.map((f) => f.path).filter((p) => p !== group.suggestedKeep);

  return (
    <DialogShell
      title={t('重复文件清理')}
      subtitle={t('按下载完成文件的 SHA-256 内容哈希比对；每个分组建议保留最早完成的文件，其余可勾选后移入系统回收站。')}
      icon={<Icon name="duplicate" size={18} />}
      width={760}
      maxHeight="min(88vh, 780px)"
      onClose={onClose}
      busy={busy}
      footer={
        <AppButton variant="glass" size="md" onClick={onClose} disabled={busy}>
          {t('关闭')}
        </AppButton>
      }
    >
      <div className="duplicates">
        <div className="duplicates-actions">
          <AppButton
            variant="primary"
            size="md"
            icon={<Icon name="search" size={14} />}
            loading={busy && groups === null}
            disabled={busy}
            onClick={() => void scan()}
          >
            {busy && groups === null ? t('扫描中…') : t('扫描重复文件')}
          </AppButton>
          <AppButton
            variant="glass"
            size="md"
            icon={<Icon name="trash" size={14} />}
            disabled={busy || selected.length === 0}
            onClick={() => void trash()}
          >
            {t('移入回收站')} ({selected.length})
          </AppButton>
          {message && <span className="duplicates-msg">{message}</span>}
        </div>

        {groups !== null && groups.length > 0 && (
          <div className="duplicates-groups">
            {groups.map((group) => (
              <div key={group.sha256} className="duplicates-group ldm-card">
                <div className="duplicates-group-head">
                  <span className="mono">{group.sha256.slice(0, 16)}…</span>
                  <span className="duplicates-group-meta">
                    {group.files.length} {t('个文件')} · {t('可回收')} {formatBytes(group.totalBytes)}
                  </span>
                </div>
                {group.files.map((file) => {
                  const keep = file.path === group.suggestedKeep;
                  return (
                    <label key={file.path} className={`duplicates-file${keep ? ' is-keep' : ''}`}>
                      <input
                        type="checkbox"
                        className="ldm-checkbox"
                        disabled={keep || busy}
                        checked={selected.includes(file.path)}
                        onChange={(e) => toggle(file.path, e.target.checked)}
                      />
                      <span className="duplicates-file-main">
                        <span className="duplicates-file-name">
                          {file.name} {keep ? `（${t('建议保留')}）` : ''}
                        </span>
                        <span className="duplicates-file-path mono">{file.path}</span>
                      </span>
                      <span className="duplicates-file-size mono">{formatBytes(file.size)}</span>
                    </label>
                  );
                })}
                {removable(group).length > 0 && (
                  <div className="duplicates-group-foot">
                    <AppButton
                      variant="quiet"
                      size="sm"
                      icon={<Icon name="checkCheck" size={13} />}
                      disabled={busy}
                      onClick={() => {
                        setSelected((prev) => {
                          const next = new Set(prev);
                          for (const p of removable(group)) next.add(p);
                          return [...next];
                        });
                      }}
                    >
                      {t('选中该组全部可回收文件')}
                    </AppButton>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </DialogShell>
  );
}