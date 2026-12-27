/**
 * Media post-processing presets + pure ffmpeg progress/encoder parsers.
 * Shared by the main process (ffmpeg runner) and UI (preset picker) so the
 * labels and values never drift apart.
 */

import type { TranscodeHardwareMode, TranscodeTarget } from './types';

export interface TranscodePreset {
  target: TranscodeTarget;
  label: string;
  description: string;
  kind: 'video' | 'audio';
}

export const TRANSCODE_PRESETS: TranscodePreset[] = [
  {
    target: 'mp4',
    label: 'MP4（H.264 + AAC）',
    description: '兼容性最好的默认预设：H.264 视频 + AAC 192k 音频，faststart 便于在线播放。',
    kind: 'video',
  },
  {
    target: 'mp4-h265',
    label: 'MP4（H.265 / HEVC，更小体积）',
    description: 'H.265 编码，通常比 H.264 节省约 30% 体积，部分老设备不支持。',
    kind: 'video',
  },
  {
    target: 'mp4-720p',
    label: 'MP4 720p（压缩分辨率）',
    description: '按高度缩放到 720p（宽度自动保持比例），适合手机观看或节省空间。',
    kind: 'video',
  },
  {
    target: 'mp4-1080p',
    label: 'MP4 1080p（压缩分辨率）',
    description: '按高度缩放到 1080p（宽度自动保持比例），兼顾清晰度与体积。',
    kind: 'video',
  },
  {
    target: 'mp3',
    label: '仅提取 MP3 音频',
    description: '丢弃视频，使用 LAME VBR 质量 2 输出 MP3。',
    kind: 'audio',
  },
  {
    target: 'm4a',
    label: '仅提取 M4A 音频',
    description: '丢弃视频，使用 AAC 192k 输出 M4A。',
    kind: 'audio',
  },
];

export const TRANSCODE_TARGET_LIST: TranscodeTarget[] = TRANSCODE_PRESETS.map((preset) => preset.target);

export function isTranscodeTarget(value: unknown): value is TranscodeTarget {
  return typeof value === 'string' && (TRANSCODE_TARGET_LIST as string[]).includes(value);
}

export function isVideoTranscodeTarget(target: TranscodeTarget): boolean {
  return target.startsWith('mp4');
}

export function transcodeOutputExtension(target: TranscodeTarget): string {
  return isVideoTranscodeTarget(target) ? 'mp4' : target;
}

export function transcodeOutputBaseName(inputPath: string, target: TranscodeTarget): string {
  const slash = Math.max(inputPath.lastIndexOf('/'), inputPath.lastIndexOf('\\'));
  const fileName = slash >= 0 ? inputPath.slice(slash + 1) : inputPath;
  const dot = fileName.lastIndexOf('.');
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = transcodeOutputExtension(target);
  // Legacy-compatible names for the three original targets; qualified names for new presets.
  if (target === 'mp4' || target === 'mp3' || target === 'm4a') return `${base}.converted.${ext}`;
  return `${base}.converted.${target}.${ext}`;
}

/** Parse ffmpeg's "Duration: 00:01:02.34" from stderr. */
export function parseFfmpegDuration(text: string): number | null {
  const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(text);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  const total = hours * 3600 + minutes * 60 + seconds;
  return Number.isFinite(total) && total > 0 ? total : null;
}

export interface FfmpegProgressUpdate {
  /** Seconds of media processed, when available. */
  outTimeSec?: number;
  /** True when ffmpeg reported progress=end. */
  ended: boolean;
}

/** Parse one line of `ffmpeg -progress pipe:1` output. */
export function parseFfmpegProgressLine(line: string): FfmpegProgressUpdate | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const eq = trimmed.indexOf('=');
  if (eq <= 0) return null;
  const key = trimmed.slice(0, eq).trim();
  const value = trimmed.slice(eq + 1).trim();
  if (key === 'progress') return { ended: value === 'end' };
  if (key === 'out_time_us' || key === 'out_time_ms') {
    const micros = Number(value);
    if (!Number.isFinite(micros) || micros < 0) return null;
    // ffmpeg's out_time_ms is historically reported in microseconds too.
    return { outTimeSec: micros / 1_000_000, ended: false };
  }
  if (key === 'out_time') {
    const match = /^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(value);
    if (!match) return null;
    return {
      outTimeSec: Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]),
      ended: false,
    };
  }
  return null;
}

export function percentFromOutTime(outTimeSec: number, durationSec: number | null): number {
  if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 0) return 0;
  const raw = (outTimeSec / durationSec) * 100;
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(99, Math.round(raw * 10) / 10));
}

export interface DetectedEncoders {
  h264: string[];
  h265: string[];
}

/** Parse `ffmpeg -encoders` output into available hardware encoders (for h264/hevc). */
export function parseEncoderList(output: string): DetectedEncoders {
  const names = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*[A-Z.]{2,6}\s+([A-Za-z0-9_]+)\s+/.exec(line);
    if (match) names.add(match[1]);
  }
  const pick = (candidates: string[]): string[] => candidates.filter((name) => names.has(name));
  return {
    h264: pick(['h264_nvenc', 'h264_qsv', 'h264_amf']),
    h265: pick(['hevc_nvenc', 'hevc_qsv', 'hevc_amf']),
  };
}

export type VideoEncoder =
  | 'libx264'
  | 'libx265'
  | 'h264_nvenc'
  | 'hevc_nvenc'
  | 'h264_qsv'
  | 'hevc_qsv'
  | 'h264_amf'
  | 'hevc_amf';

export function isHardwareEncoder(encoder: string): boolean {
  return /nvenc|qsv|amf/.test(encoder);
}

/** Decide which ffmpeg video encoder to use for a preset. */
export function pickVideoEncoder(
  target: TranscodeTarget,
  detected: DetectedEncoders | null,
  mode: TranscodeHardwareMode = 'auto',
): VideoEncoder {
  const wantsH265 = target === 'mp4-h265';
  if (mode !== 'off' && detected) {
    const pool = wantsH265 ? detected.h265 : detected.h264;
    if (pool.length) {
      const encoder = pool[0];
      if (
        encoder === 'h264_nvenc' ||
        encoder === 'hevc_nvenc' ||
        encoder === 'h264_qsv' ||
        encoder === 'hevc_qsv' ||
        encoder === 'h264_amf' ||
        encoder === 'hevc_amf'
      ) {
        return encoder;
      }
    }
  }
  return wantsH265 ? 'libx265' : 'libx264';
}

export function kindOfPreset(target: TranscodeTarget): 'video' | 'audio' {
  return isVideoTranscodeTarget(target) ? 'video' : 'audio';
}