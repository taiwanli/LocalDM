import type { CapturePayload, Category, MediaKind } from '../../shared/types';
import { isAllowedDownloadUrl, isMagnetUrl } from '../../shared/url';

export const CAPTURE_PATH = '/capture';
export const MAX_CAPTURE_BODY_BYTES = 256 * 1024;

const ALLOWED_KINDS = new Set<MediaKind>([
  'direct',
  'video-platform',
  'sniffed-media',
  'torrent',
  'magnet',
]);
const ALLOWED_CATEGORIES = new Set<Category>([
  'video',
  'music',
  'program',
  'archive',
  'document',
  'model',
  'torrent',
  'other',
]);

export function parseCaptureBody(raw: string): CapturePayload {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_CAPTURE_BODY_BYTES) {
    throw new Error('[capture] body missing or too large');
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('[capture] invalid JSON');
  }
  if (!data || typeof data !== 'object') {
    throw new Error('[capture] payload must be object');
  }
  const payload = data as Partial<CapturePayload>;
  const urlRaw = payload.url;
  const magnet = typeof urlRaw === 'string' && isMagnetUrl(urlRaw);
  const urlOk =
    typeof urlRaw === 'string' &&
    (magnet ? urlRaw.length <= 4096 : isAllowedDownloadUrl(urlRaw));
  if (!urlOk || typeof payload.url !== 'string') {
    throw new Error(
      '[capture] url must be http(s)/ftp/ftps/sftp/webdav/webdavs/magnet and within length limit',
    );
  }
  const kind = (payload.kind ?? 'direct') as MediaKind;
  if (!ALLOWED_KINDS.has(kind)) {
    throw new Error(`[capture] unsupported kind=${String(payload.kind)}`);
  }
  const category =
    payload.category && ALLOWED_CATEGORIES.has(payload.category) ? payload.category : undefined;
  return {
    kind,
    url: payload.url.trim(),
    pageUrl: typeof payload.pageUrl === 'string' ? payload.pageUrl.slice(0, 2048) : undefined,
    title: typeof payload.title === 'string' ? payload.title.slice(0, 500) : undefined,
    suggestedFilename:
      typeof payload.suggestedFilename === 'string'
        ? payload.suggestedFilename.slice(0, 300)
        : undefined,
    category,
    headers:
      payload.headers && typeof payload.headers === 'object'
        ? Object.fromEntries(
            Object.entries(payload.headers)
              .filter(([, value]) => typeof value === 'string')
              .slice(0, 20)
              .map(([key, value]) => [key.slice(0, 64), String(value).slice(0, 2000)]),
          )
        : undefined,
    saveDir:
      typeof payload.saveDir === 'string' && payload.saveDir.trim()
        ? payload.saveDir.trim().slice(0, 1024)
        : undefined,
    startPaused: payload.startPaused === true ? true : undefined,
    priority: payload.priority === 0 || payload.priority === 2 ? payload.priority : undefined,
    source: 'browser',
    mirrors: Array.isArray(payload.mirrors)
      ? payload.mirrors
          .filter((item): item is string => typeof item === 'string' && isAllowedDownloadUrl(item))
          .slice(0, 8)
      : undefined,
    btSelectFiles:
      typeof payload.btSelectFiles === 'string' ? payload.btSelectFiles.slice(0, 120) : undefined,
    btSeedRatio:
      Number.isFinite(Number(payload.btSeedRatio)) && Number(payload.btSeedRatio) > 0
        ? Number(payload.btSeedRatio)
        : undefined,
    btSeedTimeMin:
      Number.isFinite(Number(payload.btSeedTimeMin)) && Number(payload.btSeedTimeMin) > 0
        ? Number(payload.btSeedTimeMin)
        : undefined,
    btUploadLimitBps:
      Number.isFinite(Number(payload.btUploadLimitBps)) && Number(payload.btUploadLimitBps) > 0
        ? Math.floor(Number(payload.btUploadLimitBps))
        : undefined,
  };
}
