/** System power actions used after all downloads finish. */

import type { AfterAllCompleteAction } from '../shared/types';

export interface SystemCommand {
  command: string;
  args: string[];
}

/**
 * Build the OS command for sleep/hibernate/shutdown. Returns null for 'none', 'quit'
 * (handled by the caller via app.quit) and non-Windows platforms.
 */
export function buildAfterAllCommand(
  action: AfterAllCompleteAction,
  platform: NodeJS.Platform = process.platform,
): SystemCommand | null {
  if (action === 'none' || action === 'quit') return null;
  if (platform !== 'win32') return null;
  switch (action) {
    case 'sleep':
      // SetSuspendState(0=Sleep, 1=Force, 0=DisableWakeEvent)
      return { command: 'rundll32.exe', args: ['powrprof.dll,SetSuspendState', '0,1,0'] };
    case 'hibernate':
      return { command: 'shutdown', args: ['/h'] };
    case 'shutdown':
      return {
        command: 'shutdown',
        args: ['/s', '/t', '60', '/c', 'LocalDM: 全部下载任务已完成，60 秒后关机（取消请运行 shutdown /a）'],
      };
    default:
      return null;
  }
}

export function isValidAfterAllAction(value: unknown): value is AfterAllCompleteAction {
  return (
    value === 'none' ||
    value === 'sleep' ||
    value === 'hibernate' ||
    value === 'shutdown' ||
    value === 'quit'
  );
}