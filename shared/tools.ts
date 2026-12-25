/** External tool metadata shared by main process and renderer. */

export type ToolKind = 'yt-dlp' | 'ffmpeg' | 'aria2c';

export const TOOL_KINDS: ToolKind[] = ['yt-dlp', 'ffmpeg', 'aria2c'];

export const TOOL_LABELS: Record<ToolKind, string> = {
  'yt-dlp': 'yt-dlp',
  ffmpeg: 'ffmpeg',
  aria2c: 'aria2c',
};

export type ToolSource = 'configured' | 'managed' | 'bundled' | 'missing';

export interface ToolInfo {
  kind: ToolKind;
  label: string;
  /** Best-known executable path (configured, managed, bundled, or expected install path). */
  path: string;
  exists: boolean;
  version?: string;
  source: ToolSource;
  error?: string;
}

export type ToolProgressPhase = 'download' | 'extract' | 'verify' | 'done' | 'error';

export interface ToolProgress {
  kind: ToolKind;
  phase: ToolProgressPhase;
  /** 0–100 during the download phase. */
  percent?: number;
  receivedBytes?: number;
  totalBytes?: number;
  message?: string;
}

export type ToolSettingsKey = 'ytdlpPath' | 'ffmpegPath' | 'aria2cPath';

export const TOOL_SETTINGS_KEYS: Record<ToolKind, ToolSettingsKey> = {
  'yt-dlp': 'ytdlpPath',
  ffmpeg: 'ffmpegPath',
  aria2c: 'aria2cPath',
};

export function isToolKind(value: unknown): value is ToolKind {
  return value === 'yt-dlp' || value === 'ffmpeg' || value === 'aria2c';
}