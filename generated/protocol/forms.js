export class DialogFields extends FormData {
    get(name) {
        const value = super.get(name);
        return typeof value === 'string' ? value : null;
    }
    getAll(name) {
        const values = super.getAll(name);
        return name === 'evidence' ? values.filter(v => v instanceof File) : values.filter(v => typeof v === 'string');
    }
}
