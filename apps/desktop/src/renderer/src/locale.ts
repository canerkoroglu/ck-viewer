import { setLocale } from '@shared/i18n'

/** Imported first by main.tsx: every later module formats messages with the launch locale. */
document.documentElement.lang = setLocale(window.ck.locale)
