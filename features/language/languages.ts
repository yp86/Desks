export const languages = Object.freeze({ko:'한국어', en:'English'});

export type Language = keyof typeof languages;
export type Messages = Readonly<Record<string,string>>;
export type Parameters = Readonly<Record<string,unknown>>;

export function supportedLanguage(value: unknown): value is Language {
  return typeof value === 'string' && Object.hasOwn(languages, value);
}

export function defaultLanguage(locale?: string | null): Language {
  const language = String(locale || '').trim().toLowerCase().split(/[-_]/)[0];
  return supportedLanguage(language) ? language : 'en';
}

export const replyStyle = 'Follow the user’s language request or the language of the notebook conversation. Keep a friendly, respectful tone.';

export function formatMessage(catalog: Messages | null | undefined, source: string, params?: Parameters) {
  const message = catalog && Object.hasOwn(catalog,source) ? catalog[source] : source;
  return params ? message.replace(/\{(\w+)\}/g,(token: string, key: string)=>Object.hasOwn(params,key)?String(params[key]):token) : message;
}
