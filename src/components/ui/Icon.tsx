import type { ReactNode, SVGProps } from 'react';

export type IconName =
  | 'add'
  | 'play'
  | 'pause'
  | 'pauseAll'
  | 'resumeAll'
  | 'trash'
  | 'checkCheck'
  | 'settings'
  | 'info'
  | 'search'
  | 'sort'
  | 'video'
  | 'music'
  | 'code'
  | 'archive'
  | 'doc'
  | 'cube'
  | 'magnet'
  | 'folder'
  | 'rss'
  | 'copy'
  | 'folderOpen'
  | 'refresh'
  | 'download'
  | 'alert'
  | 'check'
  | 'close'
  | 'chevronLeft'
  | 'chevronRight'
  | 'clock'
  | 'duplicate'
  | 'list'
  | 'layers'
  | 'sparkles';

const ICONS: Record<IconName, ReactNode> = {
  add: <path d="M12 5v14M5 12h14" />,
  play: <path d="M8 5.5v13l10.5-6.5L8 5.5Z" fill="currentColor" stroke="none" />,
  pause: <path d="M9 5.5v13M15 5.5v13" strokeWidth="2.2" />,
  pauseAll: (
    <>
      <rect x="4.5" y="6" width="5.5" height="12" rx="1.6" fill="currentColor" stroke="none" />
      <rect x="14" y="6" width="5.5" height="12" rx="1.6" fill="currentColor" stroke="none" />
    </>
  ),
  resumeAll: (
    <>
      <path d="M4.5 6.5v11l8-5.5-8-5.5Z" fill="currentColor" stroke="none" />
      <path d="M12.5 6.5v11l8-5.5-8-5.5Z" fill="currentColor" stroke="none" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 7h15M9.5 7V4.8h5V7M6.8 7l.8 12h8.8l.8-12M10 10.5v5.5M14 10.5v5.5" />
    </>
  ),
  checkCheck: <path d="m3.5 12.5 4.2 4.2 7.2-8.2M12.5 16.7l.8.8 7.2-9.2" />,
  settings: (
    <>
      <path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h7M15 17h5" />
      <circle cx="15" cy="7" r="2" fill="var(--bg-elevated, #fff)" />
      <circle cx="9" cy="12" r="2" fill="var(--bg-elevated, #fff)" />
      <circle cx="13" cy="17" r="2" fill="var(--bg-elevated, #fff)" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5.5M12 7.8v.5" />
    </>
  ),
  search: (
    <>
      <circle cx="10.8" cy="10.8" r="6.3" />
      <path d="m15.6 15.6 4.4 4.4" />
    </>
  ),
  sort: <path d="M8 5v14M4.5 8.5 8 5l3.5 3.5M16 19V5M12.5 15.5 16 19l3.5-3.5" />,
  video: (
    <>
      <rect x="3.5" y="5.5" width="17" height="13" rx="3" />
      <path d="M10.2 9.3v5.4l4.6-2.7-4.6-2.7Z" fill="currentColor" stroke="none" />
    </>
  ),
  music: (
    <>
      <path d="M9 17.5V6l9-1.8v11.3" />
      <circle cx="6.8" cy="17.5" r="2.3" />
      <circle cx="15.8" cy="15.5" r="2.3" />
    </>
  ),
  code: <path d="m8.5 7-5 5 5 5M15.5 7l5 5-5 5M13.5 5.5l-3 13" />,
  archive: (
    <>
      <rect x="3.5" y="4.5" width="17" height="4.5" rx="1.5" />
      <path d="M5.2 9v9.3c0 .7.5 1.2 1.2 1.2h11.2c.7 0 1.2-.5 1.2-1.2V9M10 13h4" />
    </>
  ),
  doc: (
    <>
      <path d="M6 3.8h7.2L18 8.6v11.6H6V3.8Z" />
      <path d="M13 3.8v5h5M9 13h6M9 16.5h6" />
    </>
  ),
  cube: (
    <>
      <path d="m12 3.5 8 4.6v8L12 20.7l-8-4.6v-8l8-4.6Z" />
      <path d="m4.3 8.3 7.7 4.4 7.7-4.4M12 12.7v7.6" />
    </>
  ),
  magnet: (
    <>
      <path d="M5.5 4.5v8a6.5 6.5 0 0 0 13 0v-8h-4.2v8a2.3 2.3 0 0 1-4.6 0v-8H5.5Z" />
      <path d="M5.5 8.5h4.2M14.3 8.5h4.2" />
    </>
  ),
  folder: <path d="M3.5 7.2c0-.9.7-1.6 1.6-1.6h4l2 2.2h7.8c.9 0 1.6.7 1.6 1.6v7.9c0 .9-.7 1.6-1.6 1.6H5.1c-.9 0-1.6-.7-1.6-1.6V7.2Z" />,
  rss: (
    <>
      <circle cx="6" cy="18" r="1.4" fill="currentColor" stroke="none" />
      <path d="M4.8 10.5a8.7 8.7 0 0 1 8.7 8.7M4.8 5.5A13.7 13.7 0 0 1 18.5 19.2" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2.2" />
      <path d="M15.5 8.5v-2a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2" />
    </>
  ),
  folderOpen: <path d="M3.5 8V6.2c0-.8.6-1.4 1.4-1.4h4.2l1.8 2h7.3c.8 0 1.4.6 1.4 1.4v1.3M4.8 9.5h15.7l-2 9.2c-.1.6-.7 1-1.3 1H5.9c-.7 0-1.3-.5-1.4-1.2L3.5 10.7c0-.7.5-1.2 1.3-1.2Z" />,
  refresh: <path d="M19.2 8.5A8.2 8.2 0 1 0 20.2 14M19.2 4v4.8h-4.8" />,
  download: <path d="M12 4v11M7.5 11.2 12 15.7l4.5-4.5M5 19.5h14" />,
  alert: (
    <>
      <path d="M12 4.2 21 19.5H3L12 4.2Z" />
      <path d="M12 9.5v4.8M12 17v.4" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 6.5" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  chevronLeft: <path d="m14.5 6-6 6 6 6" />,
  chevronRight: <path d="m9.5 6 6 6-6 6" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  duplicate: (
    <>
      <rect x="4.5" y="4.5" width="10.5" height="10.5" rx="2.2" />
      <rect x="9" y="9" width="10.5" height="10.5" rx="2.2" />
    </>
  ),
  list: <path d="M8.5 6.5h11M8.5 12h11M8.5 17.5h11M4.5 6.5h.3M4.5 12h.3M4.5 17.5h.3" />,
  layers: <path d="m12 3.8 8.5 4.5-8.5 4.5L3.5 8.3 12 3.8ZM4.5 12.2l7.5 4 7.5-4M4.5 16.2l7.5 4 7.5-4" />,
  sparkles: <path d="M12 4.2 13.5 9l4.8 1.5-4.8 1.5L12 16.8l-1.5-4.8L5.7 10.5 10.5 9 12 4.2ZM18.2 15.2l.7 2.1 2.1.7-2.1.7-.7 2.1-.7-2.1-2.1-.7 2.1-.7.7-2.1Z" />,
};

export function Icon({
  name,
  size = 16,
  className,
  ...props
}: { name: IconName; size?: number } & Omit<SVGProps<SVGSVGElement>, 'name'>) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className ? `ldm-icon ${className}` : 'ldm-icon'}
      {...props}
    >
      {ICONS[name]}
    </svg>
  );
}