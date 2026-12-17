export const languages = Object.freeze({ ko: '한국어', en: 'English' });
export function supportedLanguage(value) {
    return typeof value === 'string' && Object.hasOwn(languages, value);
}
export function defaultLanguage(locale) {
    const language = String(locale || '').trim().toLowerCase().split(/[-_]/)[0];
    return supportedLanguage(language) ? language : 'en';
}
export const replyStyle = 'Follow the user’s language request or the language of the notebook conversation. Keep a friendly, respectful tone.';
export function formatMessage(catalog, source, params) {
    const message = catalog && Object.hasOwn(catalog, source) ? catalog[source] : source;
    return params ? message.replace(/\{(\w+)\}/g, (token, key) => Object.hasOwn(params, key) ? String(params[key]) : token) : message;
}
