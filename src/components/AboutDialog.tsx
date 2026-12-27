import { useEffect, useState, type CSSProperties } from 'react';
import type { AboutInfo, UpdateDownloadResult, UpdateInfo, UpdateProgress } from '@shared/ipc';
import { UPDATE_CHANNEL_LABELS, type UpdateChannel } from '@shared/types';
import { t } from '../i18n';
import { DialogShell } from './ui/DialogShell';
import { AppButton } from './ui/AppButton';
import { Icon } from './ui/Icon';

interface Props {
  about: AboutInfo;
  appName: string;
  apiToken?: string;
  updateChannel?: UpdateChannel;
  onClose: () => void;
  onOpenLogs?: () => void;
}

function Row({
  label,
  value,
  mono,
  onCopy,
}: {
  label: string;
  value: string;
  mono?: boolean;
  onCopy?: () => void;
}) {
  return (
    <div className="about-row">
      <span className="about-k">{label}</span>
      <span className={`about-v${mono ? ' mono' : ''}`} title={value}>
        {value}
      </span>
      {onCopy && (
        <AppButton variant="quiet" size="sm" icon={<Icon name="copy" size={13} />} onClick={onCopy} title={t('复制')}>
          {t('复制')}
        </AppButton>
      )}
    </div>
  );
}

/** Prefer a Setup .exe, then any .exe, then zip/msi — mirrors the updater picker. */
function pickAsset(info: UpdateInfo): UpdateInfo['assets'][number] | null {
  const installers = info.assets.filter((a) => /\.(exe|msi|zip)$/i.test(a.name));
  return (
    installers.find((a) => /setup/i.test(a.name)) ||
    installers.find((a) => /\.exe$/i.test(a.name)) ||
    installers[0] ||
    null
  );
}

export function AboutDialog({ about, appName, apiToken, updateChannel = 'stable', onClose, onOpenLogs }: Props) {
  const [copied, setCopied] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [downloaded, setDownloaded] = useState<UpdateDownloadResult | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    const bridge = window.localdm;
    if (!bridge) return undefined;
    return bridge.onUpdateProgress((p) => setProgress(p));
  }, []);

  const copy = (text: string, key: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        setCopied(key);
        window.setTimeout(() => setCopied(null), 1200);
      },
      () => undefined,
    );
  };

  const checkUpdate = async () => {
    const bridge = window.localdm;
    if (!bridge || checking) return;
    setChecking(true);
    setCheckError(null);
    setUpdateInfo(null);
    setDownloaded(null);
    setProgress(null);
    setDownloadError(null);
    try {
      setUpdateInfo(await bridge.checkUpdate(updateChannel));
    } catch (error: unknown) {
      setCheckError(error instanceof Error ? error.message : String(error));
    } finally {
      setChecking(false);
    }
  };

  const asset = updateInfo ? pickAsset(updateInfo) : null;

  const download = async () => {
    const bridge = window.localdm;
    if (!bridge || !asset || downloading) return;
    setDownloading(true);
    setDownloadError(null);
    setDownloaded(null);
    try {
      const result = await bridge.downloadUpdate(asset);
      setDownloaded(result);
    } catch (error: unknown) {
      setDownloadError(error instanceof Error ? error.message : String(error));
    } finally {
      setDownloading(false);
    }
  };

  const installUpdate = async () => {
    const bridge = window.localdm;
    if (!bridge?.installDownloadedUpdate || !downloaded || installing) return;
    setInstalling(true);
    setDownloadError(null);
    try {
      await bridge.installDownloadedUpdate(downloaded.path);
    } catch (error: unknown) {
      setDownloadError(error instanceof Error ? error.message : String(error));
      setInstalling(false);
    }
  };

  return (
    <DialogShell
      title={appName}
      subtitle={`v${about.version} · ${t('关于 LocalDM')}`}
      icon={<span className="about-mark" aria-hidden="true">LD</span>}
      width={580}
      maxHeight="min(88vh, 740px)"
      onClose={onClose}
      footer={
        <>
          {onOpenLogs && (
            <AppButton variant="glass" size="md" icon={<Icon name="folderOpen" size={14} />} onClick={onOpenLogs}>
              {t('日志目录')}
            </AppButton>
          )}
          <AppButton variant="primary" size="md" onClick={onClose}>
            {t('关闭')}
          </AppButton>
        </>
      }
    >
      <div className="about">
        <section className="ldm-card about-card">
          <div className="about-card-head">
            <div className="ldm-section-title">版本更新</div>
            <span className="about-channel">{t('通道')}：{UPDATE_CHANNEL_LABELS[updateChannel]}</span>
          </div>
          <div className="about-update-row">
            <AppButton
              variant="glass"
              size="md"
              icon={<Icon name="refresh" size={14} />}
              loading={checking}
              disabled={downloading}
              onClick={() => void checkUpdate()}
            >
              {checking ? t('检查中…') : t('检查更新')}
            </AppButton>
            {updateInfo && (
              <span className={`about-update-status${updateInfo.hasUpdate ? ' is-new' : ''}`}>
                {updateInfo.hasUpdate
                  ? `${t('发现新版本')} v${updateInfo.latestVersion}`
                  : `${t('已是最新版本')}（v${updateInfo.currentVersion}）`}
              </span>
            )}
          </div>
          {checkError && (
            <div className="ldm-hint is-error about-msg">
              {t('检查更新失败')}：{checkError}
            </div>
          )}
          {updateInfo?.hasUpdate && (
            <>
              {updateInfo.notes && <div className="about-release-notes">{updateInfo.notes.slice(0, 600)}</div>}
              {!asset ? (
                <div className="ldm-hint about-msg">{t('该版本没有可下载的安装包，请到 GitHub Releases 查看。')}</div>
              ) : (
                <>
                  <div className="about-asset mono">
                    {asset.name}
                    {asset.size > 0 ? ` · ${(asset.size / 1024 / 1024).toFixed(1)} MB` : ''}
                  </div>
                  <div className="about-update-row">
                    <AppButton
                      variant="primary"
                      size="md"
                      icon={<Icon name="download" size={14} />}
                      loading={downloading}
                      onClick={() => void download()}
                    >
                      {downloading ? t('下载中…') : t('下载安装包')}
                    </AppButton>
                    {progress?.stage === 'downloading' && (
                      <span className="about-update-status mono">
                        {progress.percent}% ({(progress.receivedBytes / 1024 / 1024).toFixed(1)} MB)
                      </span>
                    )}
                    {progress?.stage === 'verifying' && (
                      <span className="about-update-status">{t('校验 SHA-256 中…')}</span>
                    )}
                  </div>
                  {progress?.stage === 'downloading' && (
                    <div className="progress-track about-track">
                      <div
                        className="progress-fill"
                        data-active="true"
                        style={
                          {
                            '--progress': Math.max(0, Math.min(1, progress.percent / 100)),
                          } as CSSProperties
                        }
                      />
                    </div>
                  )}
                </>
              )}
            </>
          )}
          {downloadError && <div className="ldm-hint is-error about-msg">{downloadError}</div>}
          {downloaded && (
            <div className="about-result">
              <div className={`ldm-hint ${downloaded.verified ? 'is-ok' : ''}`}>
                {downloaded.verified
                  ? t('安装包已下载并通过发布校验文件校验')
                  : t('安装包已下载（发布未附带校验文件，请自行核对哈希）')}
              </div>
              {downloaded.portable && (
                <div className="ldm-hint about-msg">
                  {t('这是便携版：请退出 LocalDM 后手动替换旧 exe。')}
                </div>
              )}
              <div className="mono about-sha">SHA-256: {downloaded.sha256}</div>
              <div className="about-update-row">
                {!downloaded.portable && (
                  <AppButton
                    variant="primary"
                    size="md"
                    icon={<Icon name="download" size={14} />}
                    loading={installing}
                    disabled={installing}
                    onClick={() => void installUpdate()}
                  >
                    {installing ? t('正在安装…') : t('静默安装并重启')}
                  </AppButton>
                )}
                <AppButton
                  variant={downloaded.portable ? 'primary' : 'glass'}
                  size="md"
                  icon={<Icon name="folderOpen" size={14} />}
                  onClick={() => void window.localdm?.openUpdateFile(downloaded.path)}
                >
                  {t('打开安装包')}
                </AppButton>
                <AppButton
                  variant="glass"
                  size="md"
                  icon={<Icon name="copy" size={14} />}
                  onClick={() => copy(downloaded.sha256, 'sha')}
                >
                  {t('复制哈希')}
                </AppButton>
              </div>
            </div>
          )}
        </section>

        <div className="about-grid">
          <section className="ldm-card about-card">
            <div className="ldm-section-title">{t('运行环境')}</div>
            <Row label="Electron" value={about.electron} mono />
            <Row label="Chromium" value={about.chrome} mono />
            <Row label="Node" value={about.node} mono />
            <Row label={t('平台')} value={about.platform} mono />
          </section>

          <section className="ldm-card about-card">
            <div className="ldm-section-title">{t('本地服务')}</div>
            <Row label={t('API 端口')} value={String(about.apiPort)} mono />
            <Row label={t('代理')} value={about.httpProxy || t('（直连）')} mono />
            {apiToken ? <Row label="Token" value={`${apiToken.slice(0, 4)}…`} mono /> : null}
          </section>
        </div>

        <section className="ldm-card about-card">
          <div className="ldm-section-title">{t('路径')}</div>
          <Row
            label={t('用户数据')}
            value={about.userDataDir}
            mono
            onCopy={() => copy(about.userDataDir, 'ud')}
          />
          <Row
            label={t('应用路径')}
            value={about.appPath}
            mono
            onCopy={() => copy(about.appPath, 'app')}
          />
          {about.extensionPath && (
            <Row
              label={t('扩展目录')}
              value={about.extensionPath}
              mono
              onCopy={() => copy(about.extensionPath || '', 'ext')}
            />
          )}
          {copied && <div className="about-copied">{t('已复制')}</div>}
        </section>
      </div>
    </DialogShell>
  );
}