type Patch = { path: string; diff: string; before?: never; after?: never };
type Versions = { path: string; before?: string | null; after?: string | null };
type StoredFile = Patch | Versions;
type ViewHelpers = {
  escape: (text: string) => string;
  translate: (source: string) => string;
};

function isStoredFile(value: unknown): value is StoredFile {
  if (!value || typeof value !== 'object' || !('path' in value) || typeof value.path !== 'string') return false;
  if ('diff' in value && value.diff != null) return typeof value.diff === 'string';
  return (!('before' in value) || value.before == null || typeof value.before === 'string') &&
    (!('after' in value) || value.after == null || typeof value.after === 'string');
}

// Old notebooks store before/after. A stored diff may be the empty string.
export function renderSnapshot(raw: unknown, { escape, translate }: ViewHelpers): string {
  if (!raw || typeof raw !== 'object') throw new Error(translate('저장한 변경 내용을 열 수 없어요.'));
  const files: unknown = 'files' in raw ? raw.files ?? [] : [];
  if (!Array.isArray(files) || !files.every(isStoredFile)) {
    throw new Error(translate('저장한 변경 내용을 열 수 없어요.'));
  }
  const note = 'note' in raw && typeof raw.note === 'string' && raw.note
    ? raw.note : translate('이 차례에 기록된 변경본이에요.');
  const label = (text: string) => '<h3>' + escape(translate(text)) + '</h3>';
  const pre = (text: string) => '<pre>' + escape(text) + '</pre>';
  const details = files.map((file: StoredFile) => {
    const body = 'diff' in file && typeof file.diff === 'string'
      ? pre(file.diff)
      : label('변경 전') + pre(file.before ?? translate('새 파일')) +
        label('변경 후') + pre(file.after ?? translate('파일 삭제'));
    return '<details><summary>' + escape(file.path) + '</summary>' + body + '</details>';
  });
  return '<p class="form-hint">' + escape(note) + '</p>' + details.join('');
}
