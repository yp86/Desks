// Keep raw binary uploads separate from the JSON command envelope.
export const uploadPath = '/api/upload';
export function queryUrl(route, params) {
    return '/api/' + route + (params === undefined ? '' : '?' + params);
}
export function commandUrl(action) {
    return '/api/' + action;
}
export function errorInfo(value) {
    return value instanceof Error ? value : new Error(String(value));
}
