import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Modal } from 'glisse';
import { t } from '../../i18n';
import { AppButton } from './AppButton';
import { Icon } from './Icon';

interface DialogShellProps {
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  headerExtra?: ReactNode;
  footer?: ReactNode;
  width?: number | string;
  maxHeight?: string;
  size?: 'sm' | 'md' | 'lg';
  onClose: () => void;
  dismissible?: boolean;
  busy?: boolean;
  className?: string;
  ariaLabel?: string;
  children: ReactNode;
}

/**
 * Shared dialog frame built on Glisse Modal (native <dialog>, top layer, spring,
 * focus trap). A short close delay lets Glisse play its exit transition before
 * the parent unmounts this component.
 */
export function DialogShell({
  title,
  subtitle,
  icon,
  headerExtra,
  footer,
  width = 560,
  maxHeight = 'min(86vh, 720px)',
  size = 'md',
  onClose,
  dismissible = true,
  busy = false,
  className,
  ariaLabel,
  children,
}: DialogShellProps) {
  const [open, setOpen] = useState(true);
  const closingRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const requestClose = useCallback(() => {
    if (closingRef.current || busy || !dismissible) return;
    closingRef.current = true;
    setOpen(false);
    timerRef.current = window.setTimeout(() => {
      closingRef.current = false;
      onCloseRef.current();
    }, 240);
  }, [busy, dismissible]);

  const style = {
    '--lg-modal-width': typeof width === 'number' ? `${width}px` : width,
    '--lg-modal-height': maxHeight,
  } as CSSProperties;

  const label =
    ariaLabel ??
    (typeof title === 'string' || typeof title === 'number' ? String(title) : undefined) ??
    t('对话框');

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) requestClose();
      }}
      closeButton={false}
      dismissible={dismissible && !busy}
      size={size}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      className={['ldm-modal', className].filter(Boolean).join(' ')}
      style={style}
    >
      <div className="ldm-dialog">
        <header className="ldm-dialog-head">
          <div className="ldm-dialog-heading">
            {icon ? <span className="ldm-dialog-icon">{icon}</span> : null}
            <div className="ldm-dialog-titles">
              <h2 className="ldm-dialog-title">{title}</h2>
              {subtitle ? <p className="ldm-dialog-sub">{subtitle}</p> : null}
            </div>
          </div>
          <div className="ldm-dialog-head-actions">
            {headerExtra}
            <AppButton
              variant="quiet"
              size="md"
              icon={<Icon name="close" />}
              aria-label={t('关闭')}
              title={t('关闭')}
              onClick={requestClose}
              disabled={busy || !dismissible}
            />
          </div>
        </header>
        <div className="ldm-dialog-body">{children}</div>
        {footer ? <footer className="ldm-dialog-foot">{footer}</footer> : null}
      </div>
    </Modal>
  );
}