import ui from './locales/ui-en.js';
import notebook from './locales/notebook-en.js';
import settings from './locales/settings-en.js';
import merge from './locales/merge-en.js';
import {formatMessage,supportedLanguage,type Messages,type Parameters,type Language} from './languages.js';
export {languages} from './languages.js';

const catalogs: Partial<Record<Language, Messages>> = {en:{...merge,...ui,...notebook,...settings}};
const initial = globalThis.document?.documentElement.lang;
let language: Language = supportedLanguage(initial) ? initial : 'ko';
export const getLanguage = () => language;

export function setLanguage(code: unknown) {
  if (!supportedLanguage(code)) return;
  const changed = code !== language;
  language = code;
  if (globalThis.document) {
    document.documentElement.lang = code;
    if (changed) document.dispatchEvent(new Event('desks-language'));
  }
}

export function translate(code: string, source: string, params?: Parameters) {
  return formatMessage(supportedLanguage(code) ? catalogs[code] : undefined,source,params);
}

export const t = (source: string, params?: Parameters) => translate(language,source,params);

export function translateStatic(root: ParentNode = document) {
  for (const element of root.querySelectorAll<HTMLElement>('[data-i18n]')) element.textContent = t(element.dataset.i18n!);
  for (const name of ['title','aria-label','placeholder','alt']) {
    const key = 'data-i18n-' + name;
    for (const element of root.querySelectorAll('['+key+']')) element.setAttribute(name,t(element.getAttribute(key)!));
  }
}
