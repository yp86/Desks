// Server verification snapshots need this shared CLI dependency even when AI responses use fixtures.
import { isUtf8 } from 'node:buffer';
import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';

const koreanDecoder=process.platform==='win32' && /^ko\b/.test(Intl.DateTimeFormat().resolvedOptions().locale)
  ? new TextDecoder('windows-949',{fatal:true}) : null;

function decodeStderr(line) {
  const bytes=Buffer.from(line,'latin1');
  if (!isUtf8(bytes)) {
    try {
      const decoded=koreanDecoder.decode(bytes);
      if (/[가-힣]/.test(decoded) && !/[\x80-\x9f]/.test(decoded)) return decoded;
    } catch { /* Preserve undecodable bytes as UTF-8 replacement characters. */ }
  }
  return bytes.toString('utf8');
}

export function watchCliStderr(stream, output, diagnostic) {
  let privateKey=false;
  // Keep the original bytes until a complete line can be decoded.
  createInterface({input:stream.setEncoding(koreanDecoder?'latin1':'utf8'), crlfDelay:Infinity})
    .on('line', value => {
      const raw=koreanDecoder?decodeStderr(value):value;
      diagnostic(raw+'\n');
      if (!output) return;
      const line=stripVTControlCharacters(raw);
      const startsKey=/-----BEGIN [^-\n]*PRIVATE KEY-----/.test(line);
      if (!privateKey) output('stderr',line);
      if (startsKey) privateKey=true;
      if (/-----END [^-\n]*PRIVATE KEY-----/.test(line)) privateKey=false;
    });
}

export function codexCliOutput(output, event, item, completed) {
  if (!output || !item) return;
  if (item.type === 'commandExecution' || item.type === 'command_execution') {
    if (!completed) output('stdout',event+'\n'+(item.command || ''));
    else {
      const result=item.aggregatedOutput ?? item.aggregated_output;
      const exitCode=item.exitCode ?? item.exit_code;
      output('stdout',[event,item.command,result,Number.isInteger(exitCode)?'exit '+exitCode:null].filter(Boolean).join('\n'));
    }
  } else if (completed && (item.type === 'agentMessage' || item.type === 'agent_message')) {
    if (typeof item.text!=='string') return;
    let text=item.text;
    if (text.trimStart().startsWith('{')) {
      try {
        const answer=JSON.parse(text);
        if (typeof answer.status==='string' && typeof answer.text==='string') text=answer.text;
      } catch {}
    }
    output('stdout',text);
  }
}

export function watchClaudeOutput(output) {
  const commands=new Set();
  return event => {
    if (!output || event.isReplay || event.agent_id && !event.parent_tool_use_id) return;
    const blocks=Array.isArray(event.message?.content)?event.message.content:[];
    if (event.type==='assistant') {
      for (const block of blocks) {
        if (block.type==='text' && !event.parent_tool_use_id && typeof block.text==='string') output('stdout',block.text);
        if (block.type!=='tool_use' || typeof block.name!=='string' || ['StructuredOutput','SubagentHandback'].includes(block.name)) continue;
        if (block.name==='Bash' && typeof block.input?.command==='string') {
          if (typeof block.id==='string') commands.add(block.id);
          output('stdout',block.name+'\n'+block.input.command);
        } else output('stdout',block.name);
      }
    }
    if (event.type==='user') {
      for (const block of blocks) {
        if (block.type!=='tool_result' || !commands.delete(block.tool_use_id)) continue;
        const result=typeof block.content==='string' ? block.content :
          (Array.isArray(block.content)?block.content:[]).filter(part=>part.type==='text' && typeof part.text==='string').map(part=>part.text).join('\n');
        if (result) output('stdout',result);
      }
    }
    if (event.type==='result') {
      const result=event.structured_output?.text ?? event.result;
      if (typeof result==='string') output('stdout',result);
    }
  };
}

// Older Codex versions can discard bytes before writing JSON. The PowerShell error ID still identifies this diagnostic.
const garbledMissingArgument=/^��ġ ��:(\d+) ����:(\d+)\n((?:\+[^\n]*\n)+)�Ű� ���� ��Ͽ� �μ��� �����ϴ�\.(?=\n +\+ CategoryInfo *: ParserError:[^\n]*\n +\+ FullyQualifiedErrorId *: MissingArgument *$)/gm;

export function displayCliOutput(text) {
  return text.replace(garbledMissingArgument,'위치 줄:$1 문자:$2\n$3매개 변수 목록에 인수가 없습니다.');
}

export function sanitizeCliOutput(value) {
  return stripVTControlCharacters(value)
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'')
    .replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*/g,'[숨김]')
    .replace(/(\b(?:cookie|set-cookie|authorization)\s*:)\s*[^\n]+/gi,'$1 [숨김]')
    .replace(/\b(?:Bearer|Basic)\s+[\w.~+/=-]+|\b(?:sk-|ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[\w.-]{8,}/gi,'[숨김]')
    .replace(/(["']?[\w.-]*(?:password|api[-_]?key|token|secret|authorization|cookie)["']?\s*[=:]\s*|--(?:password|api[-_]?key|token|secret)\s+)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,}]+)/gi,'$1[숨김]')
    .trim();
}
