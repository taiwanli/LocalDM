import { Icon } from './ui/Icon';

/** Slim brand strip only — window controls come from the OS frame. */
export function TitleBar() {
  return (
    <header className="titlebar glass-chrome">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <Icon name="sparkles" size={14} />
        </span>
        <span className="brand-name">LocalDM</span>
        <span className="brand-divider" aria-hidden="true" />
        <span className="brand-status">
          <span className="brand-dot" aria-hidden="true" />
          就绪
        </span>
      </div>
      <span className="titlebar-tag">本地下载 · 私有空间</span>
    </header>
  );
}