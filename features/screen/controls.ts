import type {Provider,Question,Run} from '../protocol/notebook.js';
import {getLanguage,t as tr} from '../language/i18n.js';
import {escape} from '../notebook/response.js';
import {characters} from '../office/seat-motion.js';

export const icon = (name?:string) => name ? `<i class="icon i-${name}" aria-hidden="true"></i>` : '';
export const button = (action:string,label:string,cls="secondary",id="",glyph="") => `<button type="button" class="${escape(cls)}" data-action="${escape(action)}" data-id="${escape(id)}">${icon(glyph)}${escape(label)}</button>`;
export function iconButton(action:string,label:string,glyph:string,{id='',deskStyle,disabled=false,text=false}:{id?:string;deskStyle?:string;disabled?:boolean;text?:boolean}={}){
  const cls=deskStyle ? `desk-action ${deskStyle}${text?" labeled":""}` : "icon-button";
  const title=deskStyle ? "" : ` title="${escape(label)}"`;
  return `<button type="button" class="${cls}" data-action="${escape(action)}" data-id="${escape(id)}" aria-label="${escape(label)}"${title}${disabled?' disabled':''}>${icon(glyph)}${text?escape(label):''}</button>`;
}
// Status pills always pair a glyph with the label so state never depends on colour alone.
export const pillIcons:Record<string,string> = {wait:"clock",done:"check",deferred:"folder",attention:"hand",fail:"alert",stop:"stop"};
function tone(kind:string,text:string){
  if(kind!=="attention") return kind;
  if(text===tr("실행 실패") || text===tr("종료 확인 필요")) return "fail";
  return text===tr("중단됨") ? "stop" : "attention";
}
export const badge = (text:string,cls="") => { const k=tone(cls,text); return `<span class="pill ${escape(k)}">${icon(pillIcons[k])}${escape(text)}</span>`; };
export const runTone = (r:Run,questions:Question[]) => ({question:'',queued:"wait",running:"run",completed:"done",failed:"fail",cancelled:"stop",uncertain:"fail"})[r.status] || (r.status==="question" && questions.some(q=>q.runId===r.id && q.status==="open") ? "attention" : "");
export const plain = (text?:string) => String(text||"").split("\n").find(line=>line.trim())?.replace(/!?\[([^\]]*)\]\([^)]*\)/g,"$1").replace(/[*_`#>]+/g,"").trim() || "";
export const time = (value?:string | null) => value ? new Date(value).toLocaleTimeString(getLanguage(),{hour:"2-digit",minute:"2-digit",hour12:false}) : "—";
// Rows are newest-first across days, so anything older than today carries its date.
export const activityTime = (value?:string | null) => {
  if(!value) return "—";
  const at=new Date(value), now=new Date();
  if(at.toDateString()===now.toDateString()) return time(value);
  const day=at.toLocaleDateString(getLanguage(),{...(at.getFullYear()===now.getFullYear()?{}:{year:"numeric"}),month:"short",day:"numeric"});
  return `${day} ${time(value)}`;
};
const historyFormats = new Map<string,Intl.DateTimeFormat>();
export const historyDate = (value:Date) => {
  const language=getLanguage();
  if(!historyFormats.has(language)) historyFormats.set(language,new Intl.DateTimeFormat(language,{year:"numeric",month:"2-digit",day:"2-digit"}));
  return historyFormats.get(language)!.format(value);
};
export const stamp = (value?:string|null) => value ? new Date(value).toLocaleString(getLanguage()) : "";
export const face = (id:Provider|null|undefined, expression = "base") => id && characters.includes(id) ? `<span aria-hidden="true" class="avatar ${id} ${expression}"></span>` : '';

export function field(label:string,html:string){ return `<label class="field">${escape(label)}${html}</label>`; }
export function input(name:string,value='',attrs=''){ return `<input name="${name}" value="${escape(value)}" ${attrs}>`; }
export function area(name:string,value='',attrs=''){ return `<textarea name="${name}" rows="4" ${attrs}>${escape(value)}</textarea>`; }
export function options(items:readonly (readonly string[])[],selection?:string | null){
  return items.map(([v,label])=>`<option value="${escape(v)}" ${v===selection?"selected":""}>${escape(label)}</option>`).join("");
}
