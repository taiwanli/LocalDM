/** Pure helpers for scheduled starts, recurring plans and bandwidth time windows. */

import type { AppSettings, RecurrenceRule } from './types';

/** Parse "HH:mm" (24h) into minutes since midnight; invalid input returns null. */
export function parseHHMM(input: unknown): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(input ?? '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h > 23 || min > 59) return null;
  return h * 60 + min;
}

/**
 * True when local minutes-of-day falls inside [startMin, endMin).
 * Handles windows crossing midnight (e.g. 22:00 → 06:00).
 */
export function isWithinDailyWindow(minutesOfDay: number, startMin: number, endMin: number): boolean {
  if (startMin === endMin) return false;
  const m = ((minutesOfDay % 1440) + 1440) % 1440;
  if (startMin < endMin) return m >= startMin && m < endMin;
  return m >= startMin || m < endMin;
}

function localMinutes(now: Date): number {
  return now.getHours() * 60 + now.getMinutes();
}

export type ScheduleSettings = Pick<
  AppSettings,
  'globalSpeedLimitBps' | 'scheduleEnabled' | 'scheduleStart' | 'scheduleEnd' | 'scheduleLimitBps'
>;

/**
 * Speed cap (bytes/s) that should be active right now.
 * Inside the window: scheduleLimitBps (combined with the manual cap via min when both > 0).
 * Outside: the manual globalSpeedLimitBps.
 */
export function effectiveScheduledLimit(settings: ScheduleSettings, now: Date = new Date()): number {
  const manual = Math.max(0, Math.floor(Number(settings.globalSpeedLimitBps) || 0));
  if (!settings.scheduleEnabled) return manual;
  const limit = Math.max(0, Math.floor(Number(settings.scheduleLimitBps) || 0));
  if (limit <= 0) return manual;
  const start = parseHHMM(settings.scheduleStart);
  const end = parseHHMM(settings.scheduleEnd);
  if (start === null || end === null) return manual;
  if (!isWithinDailyWindow(localMinutes(now), start, end)) return manual;
  return manual > 0 ? Math.min(manual, limit) : limit;
}

/** Milliseconds until the next window boundary (for waking the scheduler); null when disabled. */
export function msUntilScheduleChange(settings: ScheduleSettings, now: Date = new Date()): number | null {
  if (!settings.scheduleEnabled) return null;
  const start = parseHHMM(settings.scheduleStart);
  const end = parseHHMM(settings.scheduleEnd);
  if (start === null || end === null || start === end) return null;
  const nowSec = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  const boundaries = [start * 60, end * 60];
  let best = Infinity;
  for (const b of boundaries) {
    let diff = b - nowSec;
    if (diff <= 0) diff += 86400;
    best = Math.min(best, diff);
  }
  return Number.isFinite(best) ? best * 1000 : null;
}

export function isValidRecurrenceRule(value: unknown): value is RecurrenceRule {
  return value === 'none' || value === 'daily' || value === 'weekdays' || value === 'weekly';
}

/**
 * Next local occurrence strictly after `after` for a recurring rule.
 * - daily: every day at HH:mm
 * - weekdays: Monday–Friday at HH:mm
 * - weekly: on `weekday` (0=Sun…6=Sat) at HH:mm
 * Returns null when the rule is 'none' or the time is invalid.
 */
export function computeNextOccurrence(
  rule: RecurrenceRule | undefined,
  timeHHMM: string | undefined,
  weekday: number | undefined,
  after: Date = new Date(),
): Date | null {
  if (!rule || rule === 'none') return null;
  const minutes = parseHHMM(timeHHMM || '00:00');
  if (minutes === null) return null;
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const targetWeekday =
    typeof weekday === 'number' && Number.isInteger(weekday) && weekday >= 0 && weekday <= 6
      ? weekday
      : after.getDay();
  for (let offset = 0; offset <= 8; offset += 1) {
    const candidate = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset, hour, minute, 0, 0);
    if (candidate.getTime() <= after.getTime()) continue;
    if (rule === 'daily') return candidate;
    if (rule === 'weekdays') {
      const day = candidate.getDay();
      if (day >= 1 && day <= 5) return candidate;
      continue;
    }
    if (rule === 'weekly') {
      if (candidate.getDay() === targetWeekday) return candidate;
    }
  }
  return null;
}

/**
 * Resolve a stored recurring task whose scheduledAt is in the past after restart.
 * Catch-up enabled → keep the overdue time (runs immediately).
 * Catch-up disabled → jump to the next future slot; null when no later slot exists.
 */
export function resolveMissedRecurrence(
  task: { repeatRule?: RecurrenceRule; repeatTime?: string; repeatWeekday?: number; repeatCatchUp?: boolean; scheduledAt?: string },
  now: Date = new Date(),
): string | null {
  if (!task.repeatRule || task.repeatRule === 'none') return task.scheduledAt ?? null;
  const scheduled = task.scheduledAt ? Date.parse(task.scheduledAt) : NaN;
  if (!Number.isFinite(scheduled) || scheduled > now.getTime()) return task.scheduledAt ?? null;
  if (task.repeatCatchUp) return task.scheduledAt ?? null;
  const next = computeNextOccurrence(task.repeatRule, task.repeatTime, task.repeatWeekday, now);
  return next ? next.toISOString() : null;
}