import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {defaultLanguage} from './public/languages.js';

let detected;
export function systemLanguage() {
  if (process.env.DESKS_WINDOWS_UI_LANGUAGE) return defaultLanguage(process.env.DESKS_WINDOWS_UI_LANGUAGE);
  if (detected) return detected;
  let locale;
  if (process.platform === 'win32') {
    // Standalone Node does not inherit the desktop host's Windows display language.
    const exe = path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
    try { locale = execFileSync(exe,['-NoProfile','-NonInteractive','-Command','(Get-UICulture).Name'],
      {windowsHide:true,encoding:'utf8',timeout:5000}).trim(); } catch {}
  } else locale = Intl.DateTimeFormat().resolvedOptions().locale;
  return detected = defaultLanguage(locale);
}
