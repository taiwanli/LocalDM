import { useCallback, useEffect, useState } from 'react';
import { Switch } from 'glisse';
import type { RemoteAccessStatus, RemotePairingPayload, RemoteScope } from '@shared/remote';
import { REMOTE_SCOPE_LABELS } from '@shared/remote';
import { t } from '../i18n';
import { DialogShell } from './ui/DialogShell';
import { AppButton } from './ui/AppButton';
import { Icon } from './ui/Icon';

interface Props {
  onClose: () => void;
  onShowNotice?: (text: string, error?: boolean) => void;
}

const SCOPES: RemoteScope[] = ['read', 'add', 'manage'];
const SESSION_TTL_OPTIONS = [
  { minutes: 60, label: '1 小时' },
  { minutes: 360, label: '6 小时' },
  { minutes: 1440, label: '24 小时' },
  { minutes: 4320, label: '3 天' },
];

function formatTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleString();
}

export function RemotePairDialog({ onClose, onShowNotice }: Props) {
  const [status, setStatus] = useState<RemoteAccessStatus | null>(null);
  const [scope, setScope] = useState<RemoteScope>('add');
  const [ttlMinutes, setTtlMinutes] = useState(10);
  const [sessionMinutes, setSessionMinutes] = useState(1440);
  const [pairing, setPairing] = useState<RemotePairingPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async (): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge) return;
    try {
      setStatus(await bridge.getRemoteStatus());
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const copyText = async (text: string, label: string): Promise<void> => {
    const bridge = window.localdm;
    const ok = await bridge?.copyText(text);
    const notice = ok ? `${label}${t('已复制')}` : t('复制失败');
    setMessage(notice);
    onShowNotice?.(notice, !ok);
  };

  const setEnabled = async (enabled: boolean): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const next = await bridge.setRemoteAccessEnabled(enabled);
      setStatus(next);
      if (!enabled) setPairing(null);
      setMessage(enabled ? (next.running ? t('局域网远程访问已开启') : t('已保存开关，但端口未能启动，请检查端口占用')) : t('局域网远程访问已关闭'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const createPairing = async (): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const payload = await bridge.createRemotePairing({ scope, ttlMinutes, sessionMinutes });
      setPairing(payload);
      setStatus(await bridge.getRemoteStatus());
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    setBusy(true);
    try {
      setStatus(await bridge.revokeRemoteSession(id));
      setMessage(t('已撤销该设备令牌'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const revokeAll = async (): Promise<void> => {
    const bridge = window.localdm;
    if (!bridge || busy) return;
    if (!window.confirm(t('撤销全部手机/远程设备令牌？已配对设备会立即失效，需要重新扫码。'))) return;
    setBusy(true);
    try {
      setStatus(await bridge.revokeAllRemoteSessions());
      setPairing(null);
      setMessage(t('已撤销全部令牌'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remainingSeconds = pairing ? Math.max(0, Math.floor((Date.parse(pairing.expiresAt) - now) / 1000)) : 0;
  const expired = pairing !== null && remainingSeconds <= 0;
  const enabled = Boolean(status?.running);

  return (
    <DialogShell
      title={t('手机扫码配对与远程添加')}
      subtitle={t('手机与电脑连接同一个局域网后，扫描一次性二维码即可在手机网页里添加、查看或管理下载任务。配对码默认 10 分钟有效、用后即焚。')}
      icon={<Icon name="layers" size={18} />}
      width={820}
      maxHeight="min(90vh, 840px)"
      onClose={onClose}
      busy={busy}
      footer={
        <AppButton variant="glass" size="md" onClick={onClose} disabled={busy}>
          {t('关闭')}
        </AppButton>
      }
    >
      <div className="remote-panel">
        <section className="ldm-card remote-card">
          <div className="remote-row">
            <div className="remote-row-main">
              <div className="wf-section-title">{t('局域网配对服务')}</div>
              <div className="wf-card-meta">
                {status?.running
                  ? `${t('正在监听')} 0.0.0.0:${status.port}`
                  : t('未启动。开启后仅接受局域网 / 回环地址，拒绝公网来源与跨站请求。')}
              </div>
            </div>
            <label className="switch-label">
              <Switch
                checked={enabled}
                disabled={busy}
                aria-label={t('开启局域网远程访问')}
                onCheckedChange={(checked) => void setEnabled(checked)}
              />
              <span>{enabled ? t('已开启') : t('已关闭')}</span>
            </label>
          </div>
          {status && status.lanUrls.length > 0 && (
            <div className="remote-urls">
              {status.lanUrls.map((url) => (
                <button
                  key={url}
                  type="button"
                  className="remote-url mono"
                  title={t('点击复制')}
                  onClick={() => void copyText(url, t('地址'))}
                >
                  {url}
                </button>
              ))}
            </div>
          )}
          {status && !status.running && enabled && (
            <div className="ldm-hint is-error">
              {t('远程访问开关已开启，但服务未运行：端口可能被占用或启动失败。可更换远程访问端口后重试。')}
            </div>
          )}
        </section>

        <section className="ldm-card remote-card">
          <div className="wf-section-title">{t('生成一次性配对码')}</div>
          <div className="form-grid-2">
            <label className="form-field">
              <span>{t('手机权限')}</span>
              <select
                className="ldm-select"
                value={scope}
                onChange={(e) => setScope(e.target.value as RemoteScope)}
                disabled={busy}
              >
                {SCOPES.map((item) => (
                  <option key={item} value={item}>
                    {REMOTE_SCOPE_LABELS[item]}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              <span>{t('配对码有效期')}</span>
              <select
                className="ldm-select"
                value={ttlMinutes}
                onChange={(e) => setTtlMinutes(Number(e.target.value) || 10)}
                disabled={busy}
              >
                {[5, 10, 30, 60].map((min) => (
                  <option key={min} value={min}>
                    {min} {t('分钟')}
                  </option>
                ))}
              </select>
            </label>
            <label className="form-field">
              <span>{t('配对后令牌有效期')}</span>
              <select
                className="ldm-select"
                value={sessionMinutes}
                onChange={(e) => setSessionMinutes(Number(e.target.value) || 1440)}
                disabled={busy}
              >
                {SESSION_TTL_OPTIONS.map((item) => (
                  <option key={item.minutes} value={item.minutes}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="subscriptions-actions">
            <AppButton
              variant="primary"
              size="md"
              icon={<Icon name="sparkles" size={14} />}
              loading={busy}
              disabled={!enabled || busy}
              onClick={() => void createPairing()}
            >
              {t('生成二维码')}
            </AppButton>
            <span className="wf-card-meta">
              {t('只读：查看任务；添加：查看并添加链接；管理：查看、添加、暂停/继续/重试、移除记录（不删除本地文件）。')}
            </span>
          </div>
        </section>

        {message && <div className="ldm-hint">{message}</div>}
        {error && <div className="ldm-hint is-error">{error}</div>}

        {pairing && (
          <section className="ldm-card remote-card remote-pair-card">
            <div className="remote-qr-wrap">
              {pairing.qrDataUrl ? (
                <img className="remote-qr" src={pairing.qrDataUrl} alt={t('配对二维码')} />
              ) : (
                <div className="remote-qr remote-qr-missing">{t('二维码生成失败，请手动输入下方配对码')}</div>
              )}
            </div>
            <div className="remote-pair-info">
              <div className="remote-code-label">{t('一次性配对码（8 位，用后即焚）')}</div>
              <div className={`remote-code mono${expired ? ' is-expired' : ''}`}>{pairing.code}</div>
              <div className="remote-pair-meta">
                {expired
                  ? t('配对码已过期，请重新生成')
                  : `${t('剩余有效时间')} ${Math.floor(remainingSeconds / 60)}:${String(remainingSeconds % 60).padStart(2, '0')}`}
              </div>
              <div className="remote-pair-meta">
                {t('本次权限')}：{REMOTE_SCOPE_LABELS[pairing.scope]} · {t('令牌有效期')} {pairing.sessionTtlMinutes} {t('分钟')}
              </div>
              <div className="remote-pair-url mono">{pairing.url}</div>
              <div className="subscriptions-actions">
                <AppButton
                  variant="glass"
                  size="sm"
                  icon={<Icon name="copy" size={13} />}
                  onClick={() => void copyText(pairing.url, t('配对链接'))}
                >
                  {t('复制链接')}
                </AppButton>
                <AppButton
                  variant="glass"
                  size="sm"
                  icon={<Icon name="copy" size={13} />}
                  onClick={() => void copyText(pairing.code, t('配对码'))}
                >
                  {t('复制配对码')}
                </AppButton>
              </div>
            </div>
          </section>
        )}

        <section className="ldm-card remote-card">
          <div className="wf-section-head">
            <div className="wf-section-title">
              {t('已配对设备')} · {status?.sessions.length ?? 0}
            </div>
            {(status?.sessions.length ?? 0) > 0 && (
              <AppButton
                variant="quiet"
                size="sm"
                tone="danger"
                disabled={busy}
                onClick={() => void revokeAll()}
              >
                {t('撤销全部')}
              </AppButton>
            )}
          </div>
          {(status?.sessions.length ?? 0) === 0 && (
            <div className="ldm-hint">{t('暂无已配对设备。生成配对码并用手机扫码后，设备会显示在这里。')}</div>
          )}
          {(status?.sessions || []).map((session) => (
            <div key={session.id} className="remote-session">
              <div className="remote-session-main">
                <div className="feed-name">
                  {session.label} · {REMOTE_SCOPE_LABELS[session.scope]}
                </div>
                <div className="feed-meta">
                  {t('配对时间')} {formatTime(session.createdAt)} · {t('到期')} {formatTime(session.expiresAt)}
                  {session.lastUsedAt ? ` · ${t('最近使用')} ${formatTime(session.lastUsedAt)}` : ''}
                </div>
              </div>
              <AppButton
                variant="quiet"
                size="sm"
                tone="danger"
                disabled={busy}
                onClick={() => void revoke(session.id)}
              >
                {t('撤销')}
              </AppButton>
            </div>
          ))}
        </section>

        <p className="diag-tip">
          {t('安全说明：配对码只保存在内存中并在兑换后立即删除；设备令牌以 SHA-256 哈希形式保存在本机，网页端只存在于手机浏览器会话存储。远程移除任务只移除记录，不会删除电脑上的文件。如需允许公网访问，请自行在设置中开启并承担风险。')}
        </p>
      </div>
    </DialogShell>
  );
}