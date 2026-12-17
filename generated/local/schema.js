export class ToolError extends Error {
    value;
    constructor(code, message, details = {}) {
        super(message);
        this.value = { code, message, ...details };
    }
}
export function validate(schema, value, path) {
    const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    const valid = [schema.type].flat().some(type => type === kind || type === 'integer' && Number.isSafeInteger(value));
    if (!valid || schema.enum && !schema.enum.includes(value))
        throw new ToolError('invalid_input', path + ' 값을 확인해 주세요.');
    if (kind === 'object' && value && typeof value === 'object') {
        for (const key of schema.required || [])
            if (!Object.hasOwn(value, key))
                throw new ToolError('invalid_input', path + '.' + key + '가 필요합니다.');
        for (const [key, item] of Object.entries(value)) {
            if (!Object.hasOwn(schema.properties, key))
                throw new ToolError('invalid_input', path + '.' + key + '는 사용할 수 없습니다.');
            validate(schema.properties[key], item, path + '.' + key);
        }
    }
    if (Array.isArray(value))
        value.forEach((item, index) => validate(schema.items, item, path + '[' + index + ']'));
}
