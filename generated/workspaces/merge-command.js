// Parse once in the registration preview and again when saving on the server.
// Backslashes in ordinary Windows paths are literal, including inside quotes.
export function splitCommand(line) {
    if (typeof line !== 'string' || /[\x00-\x1f\x7f]/.test(line) || line.length > 4096)
        throw new Error('검증 명령 한 줄을 입력해 주세요.');
    const argv = [];
    let token = '', quote = '', started = false;
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === '\\' && quote && line[i + 1] === quote) {
            token += line[++i];
            continue;
        }
        if (quote) {
            if (c === quote)
                quote = '';
            else
                token += c;
            continue;
        }
        if (c === '"' || c === "'") {
            quote = c;
            started = true;
            continue;
        }
        if (c === ' ') {
            if (started) {
                argv.push(token);
                token = '';
                started = false;
            }
            continue;
        }
        token += c;
        started = true;
    }
    if (quote)
        throw new Error('명령의 따옴표를 닫아 주세요.');
    if (started)
        argv.push(token);
    return argv;
}
