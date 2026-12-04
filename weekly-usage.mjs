import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export function codexWeek(result) {
  const limits = result?.rateLimitsByLimitId?.codex ?? result?.rateLimits;
  if (limits?.limitId && limits.limitId !== 'codex') return null;
  const week = [limits?.primary, limits?.secondary].find(w => w?.windowDurationMins === 7 * 24 * 60);
  if (!week || !validPercent(week.usedPercent)) return null;
  const reset = Number.isSafeInteger(week.resetsAt) ? new Date(week.resetsAt * 1000) : null;
  return { percent: week.usedPercent, resetsAt: reset && Number.isFinite(reset.getTime()) ? reset.toISOString() : null };
}

function validPercent(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

export function claudeWeek(result) {
  if (typeof result !== 'string') return null;
  const match = /^Current week \(all models\):\s*([\d.]+)% used\b([^\r\n]*)/im.exec(result);
  if (!match || !validPercent(Number(match[1]))) return null;
  const reset = /resets\s+([A-Za-z]{3}) (\d{1,2}), (\d{1,2}):(\d{2})(am|pm)\s*\(([^()]+)\)/i.exec(match[2]);
  let resetTime = null;
  if (reset) {
    const month = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(reset[1].toLowerCase()) + 1;
    const hour = Number(reset[3]) % 12 + (reset[5].toLowerCase() === 'pm' ? 12 : 0);
    if (month) resetTime = {month,day:Number(reset[2]),hour,minute:Number(reset[4]),zone:reset[6]};
  }
  return { percent: Number(match[1]), resetTime };
}

// Read account metadata over stdio. No thread or model turn is started.
export async function readCodexWeek(command, cwd, stopTree, signal) {
  signal?.throwIfAborted();
  const [file, ...args] = command;
  const child = spawn(file, [...args, 'app-server', '--listen', 'stdio://'], {
    cwd, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe','pipe','ignore']
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const done = Promise.withResolvers();
  const closed = new Promise(resolve => child.once('close', resolve));
  const send = msg => child.stdin.write(JSON.stringify(msg) + '\n');
  child.once('error', () => done.resolve(null));
  child.stdin.on('error', () => done.resolve(null));
  lines.on('close', () => done.resolve(null));
  lines.on('line', line => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id === 1 && msg.result) {
      send({ method:'initialized' });
      send({ id:2, method:'account/rateLimits/read', params:{} });
    } else if (msg.id === 2 || (msg.id === 1 && msg.error)) {
      done.resolve(codexWeek(msg.result));
    }
  });
  const stop = () => { done.resolve(null); stopTree(child); };
  const timer = setTimeout(stop, 12000);
  signal?.addEventListener('abort', stop, {once:true});
  try {
    send({ id:1, method:'initialize', params:{clientInfo:{name:'desks',version:'1.0'},capabilities:{}} });
    return await done.promise;
  } finally {
    child.stdin.end();
    await closed;
    signal?.removeEventListener('abort', stop);
    clearTimeout(timer);
    lines.close();
  }
}
