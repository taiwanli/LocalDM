import { translate } from '@shared/i18n';
import type { AppLanguage } from '@shared/types';

let currentLanguage: AppLanguage = 'zh';

/** Called by App whenever bootstrap/settings change; components re-render via props/state. */
export function setUiLanguage(lang: AppLanguage): void {
  currentLanguage = lang === 'en' ? 'en' : 'zh';
}

export function getUiLanguage(): AppLanguage {
  return currentLanguage;
}

/** Translate a Chinese UI string using the active language. */
export function t(text: string): string {
  return translate(text, currentLanguage);
}