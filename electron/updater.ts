/**
 * Lightweight self-update helper: checks GitHub Releases, downloads the installer asset
 * and verifies it with SHA-256 (against a published checksum asset when available).
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { sanitizeFilename } from '../shared/url';
import type { UpdateChannel } from '../shared/types';

export interface UpdateAsset {
  name: string;
  size: number;
  url: string;
}

export interface UpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  notes: string;
  htmlUrl: string;
  publishedAt: string;
  assets: UpdateAsset[];
  checksumAsset?: string;
  prerelease?: boolean;
  channel?: UpdateChannel;
}

export interface UpdateProgress {
  kind: 'update';
  stage: 'downloading' | 'verifying' | 'done' | 'error';
  fileName: string;
  receivedBytes: number;
  totalBytes: number;
  percent: number;
  message?: string;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const OWNER_REPO = 'taiwanli/LocalDM';

function stripV(value: string): string {
  return String(value || '').trim().replace(/^v/i, '');
}

/** Numeric semver compare (prerelease suffixes sort lower than the plain version). */
export function compareVersions(a: string, b: string): number {
  const [aMain, aPre = ''] = stripV(a).split('-', 2);
  const [bMain, bPre = ''] = stripV(b).split('-', 2);
  const aParts = aMain.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const bParts = bMain.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(aParts.length, bParts.length); i += 1) {
    const diff = (aParts[i] || 0) - (bParts[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (aPre === bPre) return 0;
  if (!aPre) return 1;
  if (!bPre) return -1;
  return aPre.localeCompare(bPre) > 0 ? 1 : -1;
}

/** True when asset names look like update installer packages. */
export function isInstallerAssetName(name: string): boolean {
  return /\.(exe|msi|zip)$/i.test(name) && !/\.blockmap$/i.test(name);
}

/** Pick the most relevant installer asset (prefer Setup .exe, then any .exe, then zip). */
export function pickInstallerAsset(assets: UpdateAsset[]): UpdateAsset | null {
  const installers = assets.filter((a) => isInstallerAssetName(a.name));
  return (
    installers.find((a) => /setup/i.test(a.name)) ||
    installers.find((a) => /\.exe$/i.test(a.name)) ||
    installers.find((a) => /portable/i.test(a.name)) ||
    installers[0] ||
    null
  );
}

export function findChecksumAsset(assets: UpdateAsset[]): UpdateAsset | undefined {
  return assets.find((a) => /(sha256|checksums?|SHA256SUMS)/i.test(a.name) && !/\.exe$/i.test(a.name));
}

/** Parse either "hash  filename" lines or a bare hash from a checksum file. */
export function extractChecksumForAsset(text: string, assetName: string): string | null {
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const m = /^\s*([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m && m[2] === assetName) return m[1].toLowerCase();
  }
  const bare = /^\s*([a-fA-F0-9]{64})\s*$/.exec(String(text || ''));
  if (bare && lines.filter((l) => l.trim()).length === 1) return bare[1].toLowerCase();
  return null;
}

/** True when the asset name looks like the portable build. */
export function isPortableAssetName(name: string): boolean {
  return /portable/i.test(String(name || ''));
}

interface GitHubReleaseJson {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: Array<{ name?: string; size?: number; browser_download_url?: string }>;
}

function mapRelease(data: GitHubReleaseJson, currentVersion: string, channel: UpdateChannel = 'stable'): UpdateInfo {
  const latestVersion = stripV(String(data.tag_name || data.name || ''));
  if (!latestVersion) throw new Error('[Update] release has no version tag');
  const assets: UpdateAsset[] = (data.assets || [])
    .filter((a) => a && a.name && a.browser_download_url)
    .map((a) => ({
      name: String(a.name),
      size: Number(a.size) || 0,
      url: String(a.browser_download_url),
    }));
  const checksumAsset = findChecksumAsset(assets);
  return {
    currentVersion: stripV(currentVersion),
    latestVersion,
    hasUpdate: compareVersions(latestVersion, currentVersion) > 0,
    notes: String(data.body || ''),
    htmlUrl: String(data.html_url || `https://github.com/${OWNER_REPO}/releases/latest`),
    publishedAt: String(data.published_at || ''),
    assets,
    checksumAsset: checksumAsset?.name,
    prerelease: Boolean(data.prerelease),
    channel,
  };
}

export function parseLatestRelease(json: unknown, currentVersion: string): UpdateInfo {
  const data = (json || {}) as GitHubReleaseJson;
  if (data.draft || data.prerelease) throw new Error('[Update] latest release is not stable');
  return mapRelease(data, currentVersion, 'stable');
}

/**
 * Pick the newest release from a GitHub `/releases` array.
 * Stable channel ignores drafts and prereleases; prerelease channel accepts both marked prereleases.
 */
export function parseReleaseList(
  json: unknown,
  currentVersion: string,
  channel: UpdateChannel = 'stable',
): UpdateInfo {
  const list = Array.isArray(json) ? (json as GitHubReleaseJson[]) : [];
  const candidates = list.filter((item) => item && !item.draft && (channel === 'prerelease' || !item.prerelease));
  if (candidates.length === 0) throw new Error('[Update] no matching release found');
  const sorted = [...candidates].sort((a, b) =>
    compareVersions(String(b.tag_name || b.name || ''), String(a.tag_name || a.name || '')),
  );
  return mapRelease(sorted[0], currentVersion, channel);
}

export async function fetchLatestRelease(
  fetchImpl: FetchLike,
  currentVersion: string,
  timeoutMs = 15000,
  channel: UpdateChannel = 'stable',
): Promise<UpdateInfo> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const url =
    channel === 'prerelease'
      ? `https://api.github.com/repos/${OWNER_REPO}/releases?per_page=10`
      : `https://api.github.com/repos/${OWNER_REPO}/releases/latest`;
  try {
    const res = await fetchImpl(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'LocalDM-Updater',
      },
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`[Update] GitHub API HTTP ${res.status}`);
    const json = (await res.json()) as unknown;
    return channel === 'prerelease'
      ? parseReleaseList(json, currentVersion, 'prerelease')
      : parseLatestRelease(json, currentVersion);
  } finally {
    clearTimeout(timer);
  }
}

/** Validate that a download URL points to this repository's GitHub release assets. */
export function isAllowedUpdateUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    if (u.hostname === 'github.com') {
      return /^\/taiwanli\/LocalDM\/releases\/download\//i.test(u.pathname);
    }
    return (
      u.hostname === 'objects.githubusercontent.com' ||
      u.hostname === 'release-assets.githubusercontent.com'
    );
  } catch {
    return false;
  }
}

/** Download one asset to destDir with progress callbacks. Returns final file path. */
export async function downloadUpdateAsset(
  fetchImpl: FetchLike,
  asset: UpdateAsset,
  destDir: string,
  onProgress?: (progress: UpdateProgress) => void,
): Promise<string> {
  if (!isAllowedUpdateUrl(asset.url)) throw new Error('[Update] 不允许的下载地址');
  await fsp.mkdir(destDir, { recursive: true });
  const safeName = sanitizeFilename(asset.name || 'LocalDM-update.exe');
  const dest = path.join(destDir, safeName);
  const res = await fetchImpl(asset.url, {
    headers: { 'User-Agent': 'LocalDM-Updater', Accept: 'application/octet-stream' },
    redirect: 'follow',
  });
  if (!res.ok || !res.body) throw new Error(`[Update] 下载失败 HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || asset.size || 0;
  const tmp = `${dest}.part`;
  const out = fs.createWriteStream(tmp);
  const reader = res.body.getReader();
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        out.write(Buffer.from(value));
        received += value.byteLength;
        onProgress?.({
          kind: 'update',
          stage: 'downloading',
          fileName: safeName,
          receivedBytes: received,
          totalBytes: total,
          percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0,
        });
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.end(() => resolve());
      out.on('error', reject);
    });
  } catch (error) {
    out.destroy();
    await fsp.rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
  await fsp.rm(dest, { force: true }).catch(() => undefined);
  await fsp.rename(tmp, dest);
  return dest;
}

/** Fetch a small text asset (checksums list) with a size cap. */
export async function fetchTextAsset(fetchImpl: FetchLike, asset: UpdateAsset, maxBytes = 256 * 1024): Promise<string> {
  const res = await fetchImpl(asset.url, {
    headers: { 'User-Agent': 'LocalDM-Updater', Accept: 'application/octet-stream' },
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`[Update] 校验文件下载失败 HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > maxBytes) throw new Error('[Update] 校验文件过大');
  return text;
}

export async function sha256FileHex(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}