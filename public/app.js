import {createSkillMentions, escape, listBreak, notebookReferenceInput, progressText, promptBody, responseBody as renderResponse, tabEdit} from './response.js';
import {characters, seatMotion, workMotions} from './seat-motion.js';
import {consensusLabel, consensusNotice, consensusSeat, consensusStatus, consensusVersions, isLastTurn, isStaged, issuePause, outcomeNames, skillReport, turnLabel} from './consensus-view.js';
import {t as tr, getLanguage, setLanguage, translateStatic} from './i18n.js';
import {bindMentionCompletion} from './skill-completion.js';
import {bindWorktreeMerge,mergeCommandList,mergeRowAction} from './worktree-merge.js';
import {createComposerDrafts} from './composer-draft.js';
import {bindRequestView} from './external-requests.js';
let decisionQuestionsList,mountDecisionSteps,questionItems;
const $ = selector => document.querySelector(selector);
translateStatic();
const familiarNames = {codex:"Codex",claude:"Claude"};
let names = {...familiarNames};
const purposes = {auto:"작업 판단",chat:"대화·설계",design:"설계",jointDesign:"방향 비교",consensus:"설계 합의",review:"리뷰",projectReview:"프로젝트 리뷰",implement:"구현"};
purposes.agreedBuild='구현 합의';
purposes.consensusReview='합의 리뷰';
const modelKinds = {chat:'대화',design:'설계',review:'리뷰',implement:'구현',auto:'자동 분류',buildSummary:'합의 과정 요약',mergeChecks:'병합 검증 추천'};
const seatWorkKinds = ['chat','design','review','implement'];
function runPurpose(run){
  if(run.independentReview)return tr('독립 리뷰');
  if(run.purpose==='chat' && ['chat','design'].includes(run.modelKind))return tr(modelKinds[run.modelKind]);
  return tr(purposes[run.purpose]||run.purpose);
}
const kindNames = {goal:"작업 목표",request:"지시",activity:"활동",result:"결과",question:"결정 요청",answer:"내 답변",error:"확인 필요"};
const labels = {requests:"요청",wait:"대기",run:"진행 중",attention:"확인 필요",done:"완료",deferred:"보류"};
const taskGroups = ['attention','run','wait','done','deferred'];
const pageSize = 20;
const doneSidebarLimit = 3;
const taskLists = new Map();
let latestTaskEntries = new Map();
const emptyState = {projects:[],tasks:[],seats:[],modelSettings:[],entries:[],runs:[],questions:[],decisions:[],providers:{}};
let state = emptyState;
let deskId = location.hash.slice(1) || "office";
const projectTab = value => ['decisions','references','repositories','requests'].includes(value) ? value : 'tasks';
const rememberedTab = id => sessionStorage.getItem('desks.requests.'+id)==='open'?'requests':'tasks';
let tab = projectTab(history.state?.tab ?? rememberedTab(deskId));
let handoff = false;
let visibleBook;
let pickup;
let dragging = false;
let busy = false;
let formAction;
let restoreDialogOpener;
let refreshVersion = 0;
let signature = "";
let snapshotDesk, renderedSnapshot, renderedNotebook;
let noticeTimer;
let pendingEntry = history.state?.entryId;
let pendingRecordReturn=history.state?.recordReturn;
let composerFocusDesk, conversationRequest;

const icon = name => name ? `<i class="icon i-${name}" aria-hidden="true"></i>` : '';
const button = (action,label,cls="secondary",id="",glyph="") => `<button type="button" class="${escape(cls)}" data-action="${escape(action)}" data-id="${escape(id)}">${icon(glyph)}${escape(label)}</button>`;
function iconButton(action,label,glyph,{id="",deskStyle,disabled=false}={}){
  const cls=deskStyle ? `desk-action ${deskStyle}` : "icon-button";
  const title=deskStyle ? "" : ` title="${escape(label)}"`;
  return `<button type="button" class="${cls}" data-action="${escape(action)}" data-id="${escape(id)}" aria-label="${escape(label)}"${title}${disabled?' disabled':''}>${icon(glyph)}</button>`;
}
// Status pills always pair a glyph with the label so state never depends on colour alone.
const pillIcons = {wait:"clock",done:"check",deferred:"folder",attention:"hand",fail:"alert",stop:"stop"};
function tone(kind,text){
  if(kind!=="attention") return kind;
  if(text===tr("실행 실패") || text===tr("종료 확인 필요")) return "fail";
  return text===tr("중단됨") ? "stop" : "attention";
}
const badge = (text,cls="") => { const k=tone(cls,text); return `<span class="pill ${escape(k)}">${icon(pillIcons[k])}${escape(text)}</span>`; };
const runTone = r => ({queued:"wait",running:"run",completed:"done",failed:"fail",cancelled:"stop",uncertain:"fail"})[r.status] || (r.status==="question" && state.questions.some(q=>q.runId===r.id && q.status==="open") ? "attention" : "");
const plain = text => String(text||"").split("\n").find(line=>line.trim())?.replace(/[*_`#>]+/g,"").trim() || "";
const time = value => value ? new Date(value).toLocaleTimeString(getLanguage(),{hour:"2-digit",minute:"2-digit",hour12:false}) : "—";
const historyFormats = new Map();
const historyDate = value => {
  const language=getLanguage();
  if(!historyFormats.has(language)) historyFormats.set(language,new Intl.DateTimeFormat(language,{year:"numeric",month:"2-digit",day:"2-digit"}));
  return historyFormats.get(language).format(value);
};
const stamp = value => value ? new Date(value).toLocaleString(getLanguage()) : "";
let tasksById=new Map();
const currentTask = () => tasksById.get(deskId);
const project = () => state.projects.find(p => p.id === (currentTask()?.projectId || deskId));
const responseBody = (text,ownerDesk=deskId,mentions) => renderResponse(text,project()?.id,undefined,ownerDesk,mentions);
const face = (id, expression = "base") => characters.includes(id) ? `<span aria-hidden="true" class="avatar ${id} ${expression}"></span>` : '';
const who = id => id ? `<span class="who ${escape(id)}">${face(id)}${escape(names[id]||id)}</span>` : "—";
const crumbSep = '<i class="icon i-right sep" aria-hidden="true"></i>';
const all = (collection,id=deskId) => state[collection].filter(x => x.deskId === id);
let latestRuns=new Map(), openQuestions=new Map(), projectTasks=new Map();
let mentionsByRun=new Map();
let referencesByEntry=new Map();
const last = (collection,id=deskId) => collection==="runs"?latestRuns.get(id):all(collection,id).at(-1);
const openQuestion = (id=deskId) => openQuestions.get(id);
const tasksOf = id => projectTasks.get(id)||[];
const taskTitle = task => task.alias ? `[${task.alias}] ${task.name}` : task.name;
const active = run => ["queued","running"].includes(run?.status);
const available = provider => !!state.providers[provider]?.available;
const readyProvider = provider => available(provider) ? provider : Object.keys(names).find(available) || provider || "codex";
const reference = (id=deskId) => all("entries",id).filter(e=>["result","question","error"].includes(e.kind)).at(-1);

function status(id,done=false){
  if(tasksById.get(id)?.deferredAt) return ["deferred",tr("보류"),"deferred"];
  const run=last("runs",id);
  if(done) return tasksById.get(id)?.requestAttention?["attention",tr("원본 댓글 전송 확인 필요"),"comment-check"]:["done",tr("완료"),"done"];
  if(openQuestion(id)) return ["attention",tr("결정 필요"),"decision"];
  if(run?.mergeWait)return ["wait",tr("병합 검증 대기"),"merge-wait"];
  if(run?.status==="queued") return run.purpose==="implement"
    ? ["wait",tr("수정 차례 대기"),"edit-queued"] : ["wait",tr("실행 대기"),"queued"];
  if(run?.purpose==='jointDesign' && active(run)) {
    const steps=currentDesignSteps(run);
    if(steps.some(s=>s.status==='question')) return ['attention',tr("비교 질문 대기"),'compare-question'];
    if(steps.some(s=>s.status==='failed')) return ['attention',tr("비교 재시도 필요"),'compare-retry'];
  }
  if(run?.purpose==='consensus' && active(run)) return consensusStatus(currentDesignSteps(run),consensusInfo(run));
  if(run?.purpose==='consensusReview' && active(run)) {
    const steps=currentDesignSteps(run);
    if(steps.some(s=>s.status==='question')) return ['attention',tr('답변 필요'),'review-question'];
    if(steps.some(s=>s.status==='failed')) return ['attention',tr('재시도 필요'),'review-retry'];
  }
  if(run?.purpose==='agreedBuild' && run.status!=='uncertain'){
    const b=buildInfo(run.id);
    if(buildAttention(b))return ['attention',tr(b.label),b.planUnresolved?'build-plan-unresolved':'build-'+b.phase];
  }
  if(run?.status==="uncertain") return ["attention",tr("종료 확인 필요"),"exit-check"];
  if(run?.status==="failed") return ["attention",tr("실행 실패"),"failed"];
  if(run?.status==="cancelled") return ["attention",tr("중단됨"),"cancelled"];
  if(run?.status==="running") return ["run",tr("{purpose} 중", {purpose:tr(purposes[run.purpose] || "작업")}),
    Object.hasOwn(purposes,run.purpose) ? 'run-'+run.purpose : 'run'];
  if(run?.outcome==='unresolved') return ["wait",tr("미합의 · 다음 지시 대기"),"unresolved"];
  return run ? ["wait",tr("다음 지시 대기"),"next-instruction"] : ["wait",tr("첫 지시 대기"),"first-instruction"];
}

function counts(id){
  const tasks=tasksOf(id);
  const result={total:tasks.length,run:0,wait:0,attention:0,done:0,deferred:0};
  for(const t of tasks) result[status(t.id,t.done)[0]]++;
  return result;
}

const offlineText=()=>tr("Desks 서버에 연결할 수 없어요. 서버가 켜져 있는지 확인한 뒤 다시 시도해 주세요.");
function toast(message){
  clearTimeout(noticeTimer);
  // Chromium/WebView2 reports every network failure of fetch() with this exact message.
  if(message==="Failed to fetch") message=offlineText();
  $("#notice").textContent=message;
  $("#notice").hidden=false;
  noticeTimer=setTimeout(()=>$("#notice").hidden=true,4800);
}

async function post(action,body){
  const res=await fetch(`/api/${action}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),
    keepalive:action==='checkExtensions' && body?.background===true}).catch(()=>{throw new Error(offlineText());});
  const data=await res.json().catch(error=>{if(res.ok)throw error;return {};});
  if(!res.ok){
    const error=new Error(data.error || tr("요청 실패 ({status})", {status:res.status}));
    if(data.code) error.code=data.code;
    throw error;
  }
  return data.result;
}

async function refresh(force=false){
  const version=++refreshVersion;
  const requestedDesk=deskId;
  let next;
  try {
    const res=await fetch("/api/state?deskId="+encodeURIComponent(requestedDesk),{cache:"no-store"});
    if(!res.ok) throw new Error(String(res.status));
    next=await res.json();
  } catch(error){
    if(!signature) $("#deskContent").textContent=tr("로컬 앱에 연결할 수 없어요. Desks 실행 상태를 확인해 주세요.");
    return;
  }
  if(version!==refreshVersion) return;
  const nextSignature=JSON.stringify(next);
  if(!force && signature===nextSignature && snapshotDesk===requestedDesk) return;
  const previousLanguage=getLanguage();
  setLanguage(next.globalSettings.language);
  if(!signature || previousLanguage!==getLanguage()){
    translateStatic();
    notificationLabel();
    if(output){output.count=-1;void loadRunUsage(output);}
  }
  if(signature) notifyChanges(state,next);
  state={...emptyState,...next}; signature=nextSignature;
  snapshotDesk=requestedDesk;
  latestRuns=new Map(state.runs.map(r=>[r.deskId,r]));
  openQuestions=new Map(state.questions.filter(q=>q.status==='open').map(q=>[q.deskId,q]));
  projectTasks=Map.groupBy(state.tasks,t=>t.projectId);
  tasksById=new Map(state.tasks.map(t=>[t.id,t]));
  referencesByEntry=Map.groupBy(state.notebookReferences || [],ref=>ref.requestEntryId);
  latestTaskEntries=new Map(state.entries.filter(e=>e.kind!=='activity').map(e=>[e.deskId,e]));
  const instructions=Map.groupBy(state.entries.filter(e=>e.deskId===requestedDesk && e.author==='user'),e=>e.runId);
  mentionsByRun=new Map(all('runs',requestedDesk).map(run=>[
    run.id,createSkillMentions(instructions.get(run.id)||[],run.skillNames)
  ]));
  names=Object.fromEntries(Object.entries(state.providers).map(([id,info])=>[id,info.label||familiarNames[id]||id]));
  if(!dragging) render();
  else if(nativeNotifications) publishMiniBar();
  mergeView.sync();
}

function taskList(projectId){
  if(!taskLists.has(projectId)){
    const saved=projectId===deskId?pendingRecordReturn?.list:null;
    taskLists.set(projectId,{group:saved?.group||'all',query:saved?.query||'',page:saved?.page||1,order:null,top:0,paneTop:0,returnRow:null});
  }
  return taskLists.get(projectId);
}

function navigate(id,nextTab=rememberedTab(id),{fromHistory=false,keepNavOpen=false,entryId,stepPart,returnKey,focusComposer=false}={}){
  const previous=deskId;
  if(mergeView.isOpen()){
    if(mergeView.interceptClose()){
      if(fromHistory)history.pushState({tab},'',location.pathname+'#'+encodeURIComponent(previous));
      return;
    }
    $('#modal').close();
  }
  if($('#modal[open] [data-stage-search], #modal[open] .request-dialog')) $('#modal').close();
  const sourceProject=currentTask()?.projectId;
  const sourceList=taskLists.get(sourceProject);
  // The saved row belongs to this visit to the notebook. Consume it on departure.
  const returnRow=id===sourceProject && nextTab==='tasks' && sourceList?.returnRow===previous ? previous : null;
  if(sourceList && id!==previous) sourceList.returnRow=null;
  const leaving=$('#projectTaskList');
  if(leaving && (leaving.dataset.project!==id || nextTab!=='tasks')){
    const list=taskList(leaving.dataset.project);
    list.top=window.scrollY;
    list.paneTop=$("#deskContent").scrollTop;
    list.returnRow=leaving.querySelector(`[data-row="${CSS.escape(id)}"]`)?id:null;
  }
  pendingRecordReturn=fromHistory?history.state?.recordReturn:null;
  if(id!==previous && !returnRow && !pendingRecordReturn && taskLists.has(id)){
    Object.assign(taskList(id),{order:null,page:1,top:0,paneTop:0,returnRow:null});
  }
  if(!fromHistory && (location.hash.slice(1)!==id || entryId || history.state?.entryId)){
    const departing={...history.state,tab};
    delete departing.recordReturn;
    if(returnKey){
      const list=leaving && taskList(previous);
      departing.recordReturn={key:returnKey,top:window.scrollY,paneTop:$(taskContentScroller()).scrollTop,
        ...(list && {list:{query:list.query,group:list.group,page:list.page,shown:list.bodySearch?.matches.length||0}})};
    }
    history.replaceState(departing,'');
    history.pushState({tab:nextTab,...(entryId && {entryId,origin:sourceProject?'notebook':tab}),...(sourceProject && returnKey && {origin:'notebook'}),...(stepPart && {stepPart,query:taskList(previous).query})},'',`${location.pathname}#${encodeURIComponent(id)}`);
  }
  pendingEntry=fromHistory?history.state?.entryId:entryId;
  deskId=id;tab=nextTab;handoff=false;
  if(pendingRecordReturn?.list){
    const list=taskList(id),saved=pendingRecordReturn.list;
    if(list.query!==saved.query || list.group!==saved.group) list.order=null;
    Object.assign(list,{query:saved.query,group:saved.group,page:saved.page});
  }
  if(!keepNavOpen){
    document.body.classList.remove('nav-open');$('#toggleNav').setAttribute('aria-expanded','false');
  }
  if(id==='office'||project()) render();
  else {
    $("#deskContent").textContent=tr("책상을 불러오는 중…");
    $("#composer").hidden=true;
  }
  const list=$('#projectTaskList') && taskList(id);
  const row=returnRow && $('#projectTaskList')?.querySelector(`[data-row="${CSS.escape(returnRow)}"] button`);
  (row || $("#workspace")).focus({preventScroll:true});
  composerFocusDesk=focusComposer?id:null;
  window.scrollTo(0,list?.top || 0);$("#deskContent").scrollTop=list?.paneTop || 0;void refresh(true);
}
history.scrollRestoration='manual';
window.addEventListener('popstate',event=>navigate(location.hash.slice(1)||'office',projectTab(event.state?.tab),{fromHistory:true}));

function recordReturnButton(){
  const origin=history.state?.origin;
  if(origin==='notebook')return button('backToRecords',tr('원래 공책으로 돌아가기'),'text-button');
  return history.state?.entryId && history.state.tab===tab
    ? button('backToRecords',origin==='decisions'?tr('프로젝트 결정으로 돌아가기'):tr('검색 결과로 돌아가기'),'text-button') : '';
}

function restoreRecordLocation(){
  if(snapshotDesk!==deskId) return;
  if(pendingRecordReturn){
    const trigger=$(`[data-return-key="${CSS.escape(pendingRecordReturn.key)}"]`);
    const search=pendingRecordReturn.list && taskLists.get(deskId)?.bodySearch;
    if(search?.loading) return;
    // Reloading the notebook may have discarded the in-memory pages containing this result.
    if(search && !search.error && search.nextCursor!==null && search.matches.length<pendingRecordReturn.list.shown){
      void fetchNotebookResults(deskId,search);
      return;
    }
    if(trigger){
      trigger.focus({preventScroll:true});
      window.scrollTo(0,pendingRecordReturn.top);
      $(taskContentScroller()).scrollTop=pendingRecordReturn.paneTop;
    }
    pendingRecordReturn=null;
  }
  const id=history.state?.entryId;
  if(!id || history.state.tab!==tab) return;
  const selector=CSS.escape(id);
  const part=history.state.stepPart;
  const target=part ? $(`[data-action="designDetail"][data-id="${selector}"]`) : $(`[data-read-key="${selector}"], details[data-entry="${selector}"]`);
  if(!target && !part) return;
  target?.classList.add('record-target');
  if(pendingEntry!==id) return;
  pendingEntry=null;
  if(target){
    if(target.tagName==='DETAILS') target.open=true;
    const focus=target.matches('details')?target.querySelector('summary'):target;
    if(focus===target) focus.tabIndex=-1;
    focus.focus({preventScroll:true});
    focus.scrollIntoView({block:'center'});
  }
  if(part) void showDesignStep(id,part).catch(error=>toast(error.message));
}


const navGroupKey = (projectId,group) => `desks.nav.${group}.${projectId}`;
const projectNavKey = projectId => `desks.nav.project.${projectId}`;

function taskNavigation(projectId){
  const tasks=tasksOf(projectId);
  const groups=Map.groupBy(tasks,t=>status(t.id,t.done)[0]);
  return taskGroups.map(group=>{
    const items=groups.get(group)||[];
    if(!items.length)return '';
    const label=`${icon('nav-status')}${escape(group==='deferred'?tr("서랍"):tr(labels[group]))} ${items.length}`;
    const collapsible=group==='done' || group==='deferred';
    const expanded=!collapsible || localStorage.getItem(navGroupKey(projectId,group))==='open';
    const limit=group==='done'?doneSidebarLimit:items.length;
    const preview=expanded?items.sort(recentTaskFirst).slice(0,limit):[];
    const selected=items.find(t=>t.id===deskId);
    if(expanded && selected && !preview.includes(selected)) preview[limit-1]=selected;
    const taskButton=t=>{
      const current=t.id===deskId;
      const detail=current || group==='attention'
        ? plain(openQuestion(t.id)?.text) || [names[t.owner],status(t.id,t.done)[1]].filter(Boolean).join(' · ')
        : '';
      return `<button class="nav-task ${group} ${current?'on':''}" ${current?'aria-current="page"':''} data-action="navigate" data-id="${escape(t.id)}" title="${escape([taskTitle(t),detail].filter(Boolean).join(' · '))}"><span><span class="nav-task-name">${escape(taskTitle(t))}</span>${detail?`<small>${escape(detail)}</small>`:''}</span></button>`;
    };
    const current=!expanded && selected?taskButton(selected):'';
    const more=expanded && items.length>limit?button('allInGroup',tr("{group} {count}건 전체 보기", {group:tr(labels[group]), count:items.length}),'nav-more',group):'';
    const rows=preview.map(taskButton).join('')+more;
    if(collapsible){
      const panelId=`nav-${group}-${escape(projectId)}`;
      return `<div class="nav-group ${group}"><button type="button" class="nav-disclosure" data-action="toggleGroup" data-id="${escape(projectId)}" data-group="${group}" aria-expanded="${expanded}" aria-controls="${panelId}">${label}${icon(expanded?'down':'right')}</button><div id="${panelId}"${expanded?'':' hidden'}>${rows}</div>${current}</div>`;
    }
    return `<div class="nav-group ${group}"><small>${label}</small>${rows}</div>`;
  }).join('');
}

function sidebar(p){
  if(p && localStorage.getItem(projectNavKey(p.id))===null) localStorage.setItem(projectNavKey(p.id),'open');
  $("#navigation").innerHTML=button("navigate",tr("사무실 전체"),`nav-home ${!p?"on":""}`,"office","grid")+state.projects.map(item=>{
    const expanded=localStorage.getItem(projectNavKey(item.id))==='open';
    const n=expanded?null:counts(item.id);
    const summary=n?.run?tr("진행 {count}", {count:n.run}):"";
    const attention=n?.attention?tr("확인 {count}", {count:n.attention}):"";
    const title=[item.name,summary,attention].filter(Boolean).join(' · ');
    const id=escape(item.id), panelId=`nav-tasks-${id}`;
    return `<button class="nav-project ${p?.id===item.id?"on":""}" data-action="toggleProject" data-id="${id}" aria-expanded="${expanded}" aria-controls="${panelId}" title="${escape(title)}">${icon("folder")}<span>${escape(item.name)}</span>${summary?`<small>${escape(summary)}</small>`:""}${attention?`<em class="count">${attention}</em>`:""}${icon(expanded?'down':'right')}</button><div id="${panelId}" data-nav-project="${id}"${expanded?'':' hidden'}>${expanded?taskNavigation(item.id):''}</div>`;
  }).join("");
  const needs=state.questions.filter(q=>q.status==='open' && !tasksById.get(q.deskId)?.deferredAt).length;
  $('#toggleNav').textContent=needs?tr("목록 · 결정 {count}", {count:needs}):tr("목록");
  renderConnections();
}

let weeks, usageVersion=0, usageChecked=0;
function resetLabel(week){
  const options={month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'};
  // Claude supplies the local wall time and zone name without a year or UTC offset.
  if(week.resetTime){
    const {month,day,hour,minute,zone}=week.resetTime;
    const date=new Date(Date.UTC(2000,month-1,day,hour,minute));
    return date.toLocaleString(getLanguage(),{...options,timeZone:'UTC'})+' ('+zone+')';
  }
  return week.resetsAt && new Date(week.resetsAt).toLocaleString(getLanguage(),options);
}
function renderConnections(){
  $("#providers").innerHTML=Object.entries(names).map(([id,name])=>{
    const connected=available(id), week=weeks?.[id];
    let detail='';
    if(connected && week){
      const usedHundredths=Math.round(week.percent*100);
      const remaining=(10000-usedHundredths)/100;
      const reset=resetLabel(week);
      detail=`<div class="weekly-usage"><b>${tr("{percent}% 남음", {percent:remaining})}</b><progress max="100" value="${remaining}" aria-label="${tr("{name} 주간 잔여량", {name:escape(name)})}" aria-valuetext="${tr("{percent}% 남음", {percent:remaining})}"></progress>${reset?`<span>${tr("{time} 초기화", {time:escape(reset)})}</span>`:''}</div>`;
    }else if(connected){
      detail=`<div class="weekly-usage muted">${weeks?tr("주간 사용량 확인 불가"):tr("주간 사용량 확인 중…")}</div>`;
    }
    return `<div class="connection ${escape(id)}"><span class="dot ${connected?'ok':''}"></span><b>${escape(name)}</b><small>${connected?tr("CLI 연결됨"):tr("CLI 미연결")}</small>${detail}</div>`;
  }).join("");
}
async function refreshUsage(force=false){
  if(!force && Date.now()-usageChecked<300000)return;
  usageChecked=Date.now();
  const version=++usageVersion;
  let result;
  try{
    const response=await fetch('/api/weekly-usage',{cache:'no-store'});
    if(!response.ok)throw new Error();
    result=await response.json();
  }catch{result={};}
  if(version!==usageVersion)return;
  weeks=result;renderConnections();
}

function worker(id,pose,scope){
  if(!characters.includes(id)) return '';
  return `<i class="worker ${id} ${pose}${workMotions.includes(pose)?' working':''}" data-seat-key="${escape(scope)}:${id}" data-character="${id}" data-pose="${pose}" aria-hidden="true"></i>`;
}
const animationKey='desks.seatAnimation';
const animationVersions=[['v1','v1 · 최초판'],['v4','v4 · 16프레임']];
function animationVersion(){
  return localStorage.getItem(animationKey)==='v1'?'v1':'v4';
}
const reducedSeatMotion=matchMedia('(prefers-reduced-motion: reduce)');
const idleClips=new WeakMap();
const idleMotionMs=3000, idleHoldMs=1000;
let idleTimer;
function chooseIdlePose(last,colleagueWorking){
  if(!last && !colleagueWorking)return 'idle';
  const choices=['idle','idle-doze','idle-game','idle-look'].filter(pose=>
    pose!==last && (pose!=='idle-look' || colleagueWorking));
  return choices[Math.floor(Math.random()*choices.length)];
}
function seatImageSrc(version,character,pose){
  const revision=version==='v1'?({'idle-look':character==='codex'?'?v=2':'','idle-game':'?v=3','idle-doze':'?v=2'}[pose] || ''):'';
  return '/sprites/'+(version==='v4'?'v4':'seated')+'/'+character+'-'+pose+'.webp'+revision;
}
function seatImage(src,version){
  const image=new Image();
  image.alt='';
  image.classList.toggle('v4',version==='v4');
  image.src=src;
  return image;
}
function idleClip(pose,start){
  return {pose,start,nextAt:start+idleMotionMs+idleHoldMs};
}
async function rotateIdle(root,prior,clip,pose,image){
  const pending=clip.pending={pose};
  const stillCurrent=()=>clip.pending===pending && idleClips.get(prior)===clip && root.contains(prior);
  try{
    await image.decode();
  }catch{
    setTimeout(()=>{
      if(!stillCurrent())return;
      delete clip.pending;
      playSeats(root);
    },idleHoldMs);
    return;
  }
  if(!stillCurrent())return;
  idleClips.set(image,idleClip(pose,performance.now()));
  prior.replaceWith(image);
  playSeats(root);
}
function playSeats(root, previous = new Map(), version=animationVersion()) {
  const live=root.id==='deskContent';
  if(live)clearTimeout(idleTimer);
  const corrections=readSeatCorrections(), frames=version==='v4'?16:8;
  const colleagueWorking=!!root.querySelector('.worker.working');
  const now=performance.now();
  let nextChange=Infinity;
  for (const seat of root.querySelectorAll('[data-seat-key]')) {
    const prior=previous.get(seat.dataset.seatKey) || seat.firstElementChild;
    let pose=seat.dataset.pose;
    let clip;
    if(live && pose==='idle' && !reducedSeatMotion.matches){
      clip=idleClips.get(prior);
      if(!clip){
        clip=idleClip(chooseIdlePose(undefined,colleagueWorking),now);
      }else if(prior.classList.contains('v4')!==(version==='v4')){
        clip=idleClip(clip.pose,clip.start);
      }else if(now>=clip.nextAt || (clip.pose==='idle-look' && !colleagueWorking)){
        if(!clip.pending || (clip.pending.pose==='idle-look' && !colleagueWorking)){
          const next=chooseIdlePose(clip.pose,colleagueWorking);
          const image=seatImage(seatImageSrc(version,seat.dataset.character,next),version);
          rotateIdle(root,prior,clip,next,image);
        }
      }
      pose=clip.pose;
      if(!clip.pending)nextChange=Math.min(nextChange,clip.nextAt);
    }
    seat.classList.toggle('looking-at-colleague',pose==='idle-look');
    const src=seatImageSrc(version,seat.dataset.character,pose);
    let image=prior;
    if(image?.getAttribute('src')!==src){
      image=seatImage(src,version);
    }
    const [x,y]=seatCorrection(corrections,seatCorrectionId(seat.dataset.character,version,pose));
    // The strip is wider than one frame. Translate it independently of the frame animation.
    image.style.translate=x || y?`${x*100/(seatCorrectionSize*frames)}% ${y*100/seatCorrectionSize}%`:'';
    if(seat.firstElementChild!==image)seat.replaceChildren(image);
    if(clip){
      idleClips.set(image,clip);
      // Reparenting during a notebook refresh can restart the CSS animation.
      const animation=image.getAnimations()[0];
      if(animation)animation.currentTime=Math.min(now-clip.start,idleMotionMs);
    }else if(live){
      idleClips.delete(image);
    }
  }
  if(Number.isFinite(nextChange) && !document.hidden){
    idleTimer=setTimeout(()=>playSeats(root),Math.max(0,nextChange-performance.now()));
  }
}
reducedSeatMotion.addEventListener('change',()=>playSeats($('#deskContent')));
document.addEventListener('visibilitychange',()=>playSeats($('#deskContent')));
const layoutKey='desks.seatLayout.v1';
const defaultLayout={codex:{x:0,y:.5,size:100},claude:{x:1,y:.5,size:100}};
const minSeatSize=90,maxSeatSize=110;
const within=value=>Math.max(0,Math.min(1,value));
function readLayout(){
  const layout=structuredClone(defaultLayout);
  try{
    const saved=JSON.parse(localStorage.getItem(layoutKey));
    for(const id of characters){
      const seat=saved?.[id];
      for(const axis of ['x','y']){
        if(Number.isFinite(seat?.[axis])) layout[id][axis]=within(seat[axis]);
      }
      if(Number.isFinite(seat?.size)) layout[id].size=Math.max(minSeatSize,Math.min(maxSeatSize,Math.round(seat.size)));
    }
  }catch{}
  return layout;
}
function placeDesks(root,layout){
  const stage=root.querySelector('.studio:not(.compact) .seat-stage');
  if(stage){
    stage.classList.toggle('seats-reversed',layout.codex.x>layout.claude.x);
    // Leave room above the tallest scaled sprite, including at the top of its travel.
    const headroom=characters.map(id=>{
      const {size,y}=layout[id];
      const scale=size/100*(id==='claude'?1.1:1);
      return (scale-1)*210+18*scale-y*48;
    });
    stage.style.paddingTop=Math.ceil(Math.max(0,...headroom))+'px';
  }
  for(const piece of root.querySelectorAll('.desk-piece,.seat-label')){
    const {x,y,size}=layout[piece.dataset.seat];
    piece.style.setProperty('--desk-x',x*100+'%');
    // Labels follow the desk sideways only, so every name keeps the same height.
    if(piece.classList.contains('desk-piece')){
      piece.style.setProperty('--desk-y',String(y));
      piece.style.setProperty('--desk-scale',String(size/100));
    }
  }
}
function layoutPreview(){
  const pieces=characters.map(id=>`<button type="button" class="desk-piece" data-seat="${id}" aria-label="${tr("{name} 책상 이동", {name:familiarNames[id]})}">${worker(id,'idle','layout')}<b>${familiarNames[id]}</b></button>`);
  return `<span class="seat-stage">${pieces.join('')}</span>`;
}
function editLayout(){
  let layout=readLayout();
  let version=animationVersion();
  const choices=animationVersions.map(([id,label])=>`<label><input type="radio" name="animation" value="${id}" ${version===id?'checked':''}><span>${tr(label)}</span></label>`).join('');
  const sizes=characters.map(id=>`<div><label for="size-${id}">${familiarNames[id]}</label><input type="range" id="size-${id}" data-seat="${id}" min="${minSeatSize}" max="${maxSeatSize}" value="${layout[id].size}"><output for="size-${id}">${layout[id].size}%</output></div>`).join('');
  modal(tr("책상 배치"),`<fieldset class="animation-choice"><legend>${tr("캐릭터 애니메이션")}</legend><div>${choices}</div></fieldset>
    <div class="layout-preview">${layoutPreview()}</div>
    <fieldset class="seat-sizes"><legend>${tr("캐릭터 크기")}</legend>${sizes}</fieldset>
    <p class="form-hint">${tr("책상을 끌거나 방향키로 위치를 조정하세요. 저장하면 이 기기의 모든 프로젝트에 적용돼요.")}</p>
    <div class="layout-tools"><button type="button" class="small" id="resetLayout">${tr("기본 배치로")}</button>
    <span><a href="/paired-motion.html" target="_blank" rel="noopener">${tr("손 들기 비교")}</a> · <a href="/redraw.html" target="_blank" rel="noopener">${tr("전체 동작 비교")}</a></span></div>`,tr("배치 저장"),()=>{
    localStorage.setItem(layoutKey,JSON.stringify(layout));
    localStorage.setItem(animationKey,version);
    placeDesks($('#deskContent'),layout);
    playSeats($('#deskContent'));
  });
  const stage=$('.layout-preview .seat-stage');
  const sliders=$('.seat-sizes');
  function showSize(input){
    const percent=input.value+'%';
    input.setAttribute('aria-valuetext',percent);
    sliders.querySelector(`output[for="${input.id}"]`).value=percent;
  }
  for(const input of sliders.querySelectorAll('input')) showSize(input);
  sliders.oninput=e=>{
    const input=e.target;
    layout[input.dataset.seat].size=input.valueAsNumber;
    showSize(input);
    placeDesks(stage,layout);
  };
  playSeats(stage);
  $('.animation-choice').onchange=e=>{
    version=e.target.value;
    playSeats(stage,new Map(),version);
  };
  $('#modal').addEventListener('close',()=>stage.replaceChildren(),{once:true});
  placeDesks(stage,layout);
  let drag;
  function shift(piece,start,dx,dy){
    const travelX=Math.max(1,stage.clientWidth-piece.offsetWidth);
    const travelY=parseFloat(getComputedStyle(stage).paddingBottom);
    layout[piece.dataset.seat]={...start,x:within(start.x+dx/travelX),y:within(start.y+dy/travelY)};
    placeDesks(stage,layout);
  }
  stage.onpointerdown=e=>{
    const piece=e.target.closest('.desk-piece');
    if(!piece || !e.isPrimary || e.button!==0) return;
    piece.focus();piece.setPointerCapture(e.pointerId);
    drag={piece,pointer:e.pointerId,x:e.clientX,y:e.clientY,start:layout[piece.dataset.seat]};
  };
  stage.onpointermove=e=>{
    if(drag?.pointer===e.pointerId) shift(drag.piece,drag.start,e.clientX-drag.x,e.clientY-drag.y);
  };
  stage.onlostpointercapture=()=>{drag=null;};
  stage.onkeydown=e=>{
    const delta={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if(!delta) return;
    e.preventDefault();
    const step=e.shiftKey?10:1;
    shift(e.target,layout[e.target.dataset.seat],delta[0]*step,delta[1]*step);
  };
  $('#resetLayout').onclick=()=>{
    layout=structuredClone(defaultLayout);
    for(const input of sliders.querySelectorAll('input')){
      input.value=layout[input.dataset.seat].size;
      showSize(input);
    }
    placeDesks(stage,layout);
  };
  stage.querySelector('button').focus();
}
window.addEventListener('storage',e=>{
  if(e.key===layoutKey||e.key===null) placeDesks($('#deskContent'),readLayout());
  if(e.key===animationKey||e.key===seatCorrectionKey||e.key===null) playSeats($('#deskContent'));
});
function goalSummary(item,label){
  return item.goal?`<details class="task-goal" data-entry="goal-${escape(item.id)}"><summary>${label} · ${escape(item.goal.split("\n")[0].slice(0,90))}</summary><p class="entry-text">${escape(item.goal)}</p></details>`:"";
}
function taskGoalPanel(task){
  const goals=task.goalItems;
  if(!goals?.length)return '';
  const done=goals.filter(goal=>goal.done).length;
  return `<details class="task-goals" data-task="${escape(task.id)}" open>
    <summary><strong>${tr('작업 목표')}</strong><span>${tr('{total}개 중 {done}개 완료',{total:goals.length,done})}</span></summary>
    <ul>${goals.map(goal=>{
      const checkedBy=goal.done && goal.checkedBy && state.runs.find(run=>run.id===goal.checkedBy.runId)?.provider;
      const checker=names[checkedBy]||familiarNames[checkedBy];
      return `<li><button type="button" role="checkbox" aria-checked="${goal.done}" data-action="setTaskGoalDone" data-id="${escape(goal.id)}" ${task.deferredAt?'disabled':''}>
        <span class="goal-check" aria-hidden="true">${goal.done?icon('check'):''}</span><span>${escape(goal.text)}</span>
        ${goal.addedBy?`<small class="goal-ai ${escape(goal.addedBy)}">${escape(tr('{name} 추가',{name:names[goal.addedBy]||familiarNames[goal.addedBy]}))}</small>`:''}
        ${checker?`<small class="goal-ai ${escape(checkedBy)}" title="${escape(goal.checkedBy.reason)}">${escape(tr('{name} 체크',{name:checker}))}</small>`:''}
      </button></li>`;
    }).join('')}</ul>
  </details>`;
}
function taskStatuses(tasks){
  return tasks.map(item=>{
    const [kind,label,statusIcon]=status(item.id,item.done);
    return {item,kind,label,statusIcon,run:last('runs',item.id),question:openQuestion(item.id)};
  });
}
let miniBarSignature, lastMiniBarState, lastMiniBarReadDesk;
function publishMiniBar(){
  if(!signature) return;
  const readDesk=renderedSnapshot===state && renderedNotebook===deskId && snapshotDesk===deskId &&
    document.visibilityState==='visible' && document.hasFocus() && !document.querySelector('dialog[open]') ? deskId : null;
  if(lastMiniBarState===state && lastMiniBarReadDesk===readDesk) return;
  lastMiniBarState=state;
  lastMiniBarReadDesk=readDesk;
  const results=new Map();
  for(const run of state.runs){
    if(run.resultEntryId){
      const count=(results.get(run.deskId)?.count || 0)+1;
      results.set(run.deskId,{count,id:run.resultEntryId,sound:run.status==='question'?'knock':
        ['failed','uncertain','cancelled'].includes(run.status)?'problem':'page'});
    }
  }
  const desks=state.projects.flatMap(project=>taskStatuses(tasksOf(project.id))
    .map(d=>({...d,project})));
  function priority(d){
    if(d.kind==='attention') return 0;
    if(d.kind==='run') return 1;
    if(d.run?.status==='queued') return 2;
    return d.run ? 3 : 4;
  }
  desks.sort((a,b)=>priority(a)-priority(b) || recentTaskFirst(a.item,b.item));
  const items=[],otherDesks=[];
  for(const {item,kind,label,statusIcon,run,question,project} of desks){
    const provider=question?.provider || (kind==='wait' && !active(run) ? item.owner : null) || run?.provider;
    const result=results.get(item.id);
    const attention=run?.status==='running' && isStaged(run.purpose)
      ? currentDesignSteps(run).filter(s=>s.status==='question' || s.status==='failed')
        .map(s=>(s.status==='question'?'knock/':'problem/')+s.id+'/'+s.attempt)
      : [];
    const b=run?.purpose==='agreedBuild'&&buildInfo(run.id);
    if(buildAttention(b))attention.push((['question','start'].includes(b.phase)?'knock/':'problem/')+run.id+'/'+b.phase+'/'+b.attentionId);
    if(question) attention.push('knock/'+question.id);
    if(item.hasRequestOrigin) attention.push('intake/'+item.id);
    const visible=!item.done && !item.deferredAt;
    (visible?items:otherDesks).push({desk:item.id,title:taskTitle(item),kind,label,statusIcon,project:project.name,provider:names[provider] || provider || '',
      providerId:provider || '',resultCount:result?.count || 0,resultId:result?.id,resultSound:result?.sound,
      queuedRun:run?.status==='queued'?run.id:null,runningRun:run?.status==='running'?run.id:null,attention});
  }
  const message={type:'miniBar',language:getLanguage(),items,otherDesks,readDesk,notificationsOn:notificationsOn()};
  const serialized=JSON.stringify(message);
  if(serialized!==miniBarSignature){
    window.chrome.webview.postMessage(message);
    miniBarSignature=serialized;
  }
}
function officeView(){
  if(!state.projects.length) return `<section class="welcome"><img class="empty-art" src="/spots/empty-office.webp" width="640" height="400" alt=""><h1>${tr("첫 프로젝트 책상 만들기")}</h1><p class="description">${tr("프로젝트 폴더를 선택하면 Codex와 Claude에게 작업을 맡길 수 있어요.")}</p>${button("newProject",tr("프로젝트 만들기"),"primary","","plus")}</section>`;
  const turns=[];
  const cards=state.projects.map(p=>{
    const tasks=tasksOf(p.id);
    const desks=taskStatuses(tasks);
    const attention=desks.filter(d=>d.kind==='attention');
    const running=desks.filter(d=>d.kind==='run');
    const queued=desks.filter(d=>d.kind==='wait' && d.run?.status==='queued');
    const waiting=desks.filter(d=>d.kind==='wait' && d.run?.status!=='queued');
    const open=[...attention,...running,...queued,...waiting];
    for(const d of attention) turns.push({...d,project:p});
    const complete=tasks.filter(t=>t.done).length;
    const deferred=tasks.filter(t=>t.deferredAt).length, outside=tasks.length-deferred;
    const tone=attention.length?'attention':running.length?'run':queued.length?'queued':outside&&complete===outside?'done':'wait';
    const rows=open.slice(0,3).map(({item,kind,label,question,run})=>{
      const retry=kind==='run' && run.codexRetry;
      const provider=question?.provider || (retry && 'codex') || (kind==='wait' && run?.status!=='queued'?item.owner:run?.provider);
      const detail=[names[provider],plain(question?.text) || (kind==='run'?(retry || run.latestActivity?.split('\n')[0]):'')].filter(Boolean).join(' · ');
      return `<button class="desk-work" data-action="navigate" data-id="${escape(item.id)}"><span><b>${escape(taskTitle(item))}</b>${badge(label,kind)}</span>${detail?`<small>${face(provider,question?"raised":"base")}${escape(detail)}</small>`:''}</button>`;
    }).join('');
    const more=open.length>3?button('navigate',tr("외 {count}건 · 프로젝트 열기", {count:open.length-3}),'text-button',p.id):'';
    const idle=deferred?tr("서랍에 공책 {count}개가 있어요.",{count:deferred}):tasks.length?tr("모든 일감을 완료했어요."):tr("등록된 일감이 없어요.");
    const worktreeCount=(p.repositories||[]).filter(r=>r.type==='worktree').length;
    const worktrees=worktreeCount?button("openRepositories",tr("워크트리 {count}개",{count:worktreeCount}),"text-button",p.id):'';
    const locationRow=`<div class="desk-location"><p class="path" title="${escape(p.folder)}">${escape(p.folder)}</p>${worktrees}</div>`;
    return `<article class="office-desk ${tone}"><div class="desk-info"><h2>${button("navigate",p.name,"desk-name",p.id)}</h2>${locationRow}<div class="desk-counts"><span>${tr("진행")} <b>${running.length}</b></span><span>${tr("확인 필요")} <b>${attention.length}</b></span>${queued.length?`<span>${tr("실행 대기")} <b>${queued.length}</b></span>`:''}${outside||!deferred?`<span>${tr("완료")} <b>${complete}/${outside}</b></span>`:''}${deferred?`<span>${tr("서랍")} <b>${deferred}</b></span>`:''}</div>${rows||`<p class="desk-idle">${idle}</p>`}${more}</div></article>`;
  }).join('');
  // Everything waiting on the user, across projects, comes first.
  const inbox=turns.length?`<section class="inbox" aria-labelledby="inboxTitle"><h2 id="inboxTitle">${tr("내 차례")} <span class="count">${turns.length}</span></h2><ul>${turns.map(({item,kind,label,question,run,project:p})=>{
    const provider=question?.provider||run?.provider||item.owner;
    const detail=plain(question?.text)||(run?.status==='uncertain'?tr("CLI 종료 여부와 폴더 변경을 확인해 주세요."):tr("작업 기록에서 마지막 실행을 확인하세요."));
    return `<li><button class="inbox-row" data-action="navigate" data-id="${escape(item.id)}">${face(provider,question?"raised":"base")}<span class="inbox-main"><b>${escape(taskTitle(item))}</b><small>${escape(p.name)}${provider?' · '+escape(names[provider]):''}</small></span><span class="inbox-text">${escape(detail)}</span>${badge(label,kind)}</button></li>`;
  }).join('')}</ul></section>`:'';
  return `<div class="view-head office-head"><div><h1>${tr("사무실")}</h1><p class="description">${tr("프로젝트 책상 {count}개", {count:state.projects.length})}</p></div><div class="actions">${button('newProject',tr("프로젝트 만들기"),'primary','','plus')}</div></div>${inbox}<section class="office-grid" aria-label="${tr("프로젝트 책상")}">${cards}</section>`;
}

// Saved results and questions never change, so a redraw moves their rendered bodies instead of parsing Markdown again.
let savedBodies=null, placedBodies=null;
function entryBody(e){
  const mentions=mentionsByRun.get(e.runId);
  if(['result','question'].includes(e.kind)){
    const key=getLanguage()+'/'+(project()?.id||'')+'/'+e.id+'/'+(mentions?.key||'');
    const saved=savedBodies?.get(key);
    if(saved){
      savedBodies.delete(key);placedBodies.set(key,saved);
      return `<template data-saved-body="${escape(key)}"></template>`;
    }
    return responseBody(e.text,e.deskId,mentions).replace(/^<div/,`<div data-body="${escape(key)}"`);
  }
  if(e.author==='user') return promptBody(e.text,mentions,project(),e.deskId,referencesByEntry.get(e.id));
  return `<p class="entry-text">${progressText(e.text,mentions)}</p>`;
}
function taskTime(task){
  return latestTaskEntries.get(task.id)?.createdAt || task.createdAt || '';
}
function recentTaskFirst(a,b){
  return taskTime(b).localeCompare(taskTime(a));
}

function renderTaskResults(projectId){
  const list=taskList(projectId), tasks=tasksOf(projectId);
  const byId=new Map(tasks.map(t=>[t.id,t]));
  const query=list.query.trim().toLocaleLowerCase();
  const groups=Map.groupBy(tasks.filter(t=>taskTitle(t).toLocaleLowerCase().includes(query)),t=>status(t.id,t.done)[0]);
  const matching=(list.group==='all'?taskGroups:[list.group]).flatMap(group=>(groups.get(group)||[]).sort(recentTaskFirst)).map(t=>t.id);
  if(!list.order || !list.order.length) list.order=matching;
  // Keep the rows being read in place until the reader applies a new order.
  const order=list.order.filter(id=>{
    const task=byId.get(id);
    return task && (list.group==='all' || Boolean(task.deferredAt)===(list.group==='deferred'));
  });
  const changed=order.length!==matching.length || order.some((id,i)=>id!==matching[i]);
  const pages=Math.max(1,Math.ceil(order.length/pageSize));
  list.page=Math.min(list.page,pages);
  const offset=(list.page-1)*pageSize;
  const rows=order.slice(offset,offset+pageSize).map(id=>{
    const t=byId.get(id);
    const [kind,text]=status(t.id,t.done);
    const latest=latestTaskEntries.get(t.id);
    const recent=plain(latest?.text);
    return `<tr data-row="${escape(t.id)}"><td>${button("navigate",taskTitle(t),"table-link",t.id)}${recent?`<small class="row-summary">${escape(recent.slice(0,120))}</small>`:""}</td><td>${who(t.owner)}</td><td>${badge(text,kind)}</td><td class="time" title="${escape(stamp(taskTime(t)))}">${time(taskTime(t))}</td></tr>`;
  }).join("");
  $('#taskListTitle').textContent=query?tr('작업 이름 검색 결과'):tr('작업');
  $('#taskMatchCount').textContent=order.length;
  $('#taskOrderRefresh').hidden=!changed;
  const empty=query?`<p class="empty">${tr('일치하는 작업 이름이 없어요.')}</p>`:tasks.length?`<p class="empty">${tr("조건에 맞는 작업이 없어요.")}</p>`:`<div class="block"><h3>${tr("첫 작업을 만들어 주세요.")}</h3><p class="muted">${tr("작업마다 공책 하나와 AI별 대화가 생겨요.")}</p><div class="actions">${taskCreationButtons(tr("새 작업"))}</div></div>`;
  const pager=pages>1?`<div class="task-pager" aria-label="${tr("작업 목록 페이지")}"><button class="small" data-action="listPage" data-id="prev" ${list.page===1?'disabled':''}>${tr("이전")}</button><span>${tr("{page} / {total} 페이지", {page:list.page, total:pages})}</span><button class="small" data-action="listPage" data-id="next" ${list.page===pages?'disabled':''}>${tr("다음")}</button></div>`:'';
  $('#taskResults').innerHTML=(rows?`<div class="table-scroll"><table><thead><tr><th>${tr("작업")}</th><th>${tr("담당 AI")}</th><th>${tr("현재 상태")}</th><th>${tr("최근 활동")}</th></tr></thead><tbody>${rows}</tbody></table></div>`:empty)+pager;
  renderNotebookResults(projectId);
}

function searchResultKey(hit){
  return hit.stepId ? hit.stepId+':'+hit.part : hit.entryId;
}

async function fetchNotebookResults(projectId,search){
  search.loading=true;
  search.error='';
  const more=document.activeElement?.dataset.action==='moreNotebookMatches';
  let firstAdded;
  try {
    const {matches,nextCursor}=await post('notebook-search',{
      projectId,q:search.query,cursor:search.nextCursor??undefined,deskIds:search.deskIds
    });
    if(matches.length) firstAdded=searchResultKey(matches[0]);
    search.matches.push(...matches);
    search.nextCursor=nextCursor;
  } catch(error){search.error=error.message;}
  search.loading=false;
  if(taskList(projectId).bodySearch!==search || deskId!==projectId || tab!=='tasks') return;
  renderNotebookResults(projectId);
  if(more && firstAdded) $(`[data-return-key="${CSS.escape(firstAdded)}"]`)?.focus({preventScroll:true});
  restoreRecordLocation();
}

function renderNotebookResults(projectId){
  const panel=$('#notebookSearchResults'),list=taskList(projectId),query=list.query.trim();
  if(!query){
    clearTimeout(list.bodySearch?.timer);
    list.bodySearch=null;
    panel.hidden=true;
    panel.replaceChildren();
    return;
  }
  const tasks=tasksOf(projectId);
  const deskIds=list.group==='all'?undefined:tasks.filter(t=>status(t.id,t.done)[0]===list.group).map(t=>t.id);
  const key=JSON.stringify([query,list.group,deskIds]);
  const scope=new Set(deskIds??tasks.map(t=>t.id));
  let latestEntry=0;
  for(const id of scope)latestEntry=Math.max(latestEntry,latestTaskEntries.get(id)?.seq||0);
  const activeDesigns=new Set(state.runs.filter(r=>scope.has(r.deskId) && isStaged(r.purpose) && active(r)).map(r=>r.id));
  // Stage results and answers change between ordinary notebook entries.
  const stages=(state.designSteps||[]).filter(s=>activeDesigns.has(s.runId)).map(s=>[s.id,s.status,s.attempt,s.issueCount]);
  const latest=JSON.stringify([latestEntry,stages]);
  if(list.bodySearch?.key!==key){
    clearTimeout(list.bodySearch?.timer);
    const search={key,query,deskIds,latest,matches:[],nextCursor:null,loading:true,error:''};
    list.bodySearch=search;
    search.timer=setTimeout(()=>fetchNotebookResults(projectId,search),180);
  }
  const search=list.bodySearch;
  if(search.latest!==latest) $('#taskOrderRefresh').hidden=false;
  const rows=search.matches.map(hit=>{
    const task=tasksById.get(hit.deskId);
    if(!task) return '';
    const [kind,label]=status(task.id,task.done);
    const author=hit.author==='user'?tr('나'):names[hit.author]||familiarNames[hit.author]||hit.author;
    const detail=hit.stepId ? designLabel(hit)+(hit.author==='user'?' · '+author:'') : author+' · '+stamp(hit.createdAt);
    return `<li><button type="button" class="record-match" data-action="openRecord" data-desk="${escape(hit.deskId)}" data-id="${escape(hit.stepId || hit.entryId)}" ${hit.stepId?`data-step-part="${escape(hit.part)}"`:''} data-return-key="${escape(searchResultKey(hit))}"><span class="card-top"><b>${escape(taskTitle(task))}</b>${badge(label,kind)}<small>${escape(detail)}</small></span><span class="match-excerpt">${escape(hit.snippet)}</span></button></li>`;
  }).join('');
  const notice=search.error?`<p role="status">${escape(search.error)}</p>${button('moreNotebookMatches',tr('다시 시도'),'small')}`:
    search.loading?`<p role="status" class="muted">${tr('공책 내용을 찾는 중…')}</p>`:
    !rows?`<p class="empty">${tr('일치하는 공책 기록이 없어요.')}</p>`:
    search.nextCursor!==null?button('moreNotebookMatches',tr('기록 더 보기'),'small'):'';
  panel.hidden=false;
  panel.innerHTML=`<div class="section-head"><h2>${tr('공책 내용 검색 결과')}</h2></div>${rows?`<ul class="record-matches">${rows}</ul>`:''}${notice}`;
}

function renderProjectList(p){
  if($('#projectTaskList')?.dataset.project!==p.id || $('#projectTaskList')?.dataset.language!==getLanguage()){
    $('#deskContent').innerHTML=`<div id="projectListHeader"></div><section id="projectTaskList" data-language="${getLanguage()}" data-project="${escape(p.id)}"><div class="section-head"><h2 tabindex="-1"><span id="taskListTitle"></span> <span class="cap" id="taskMatchCount"></span></h2><div class="actions"><button type="button" id="taskOrderRefresh" data-action="refreshTaskOrder" class="small" hidden>${tr("목록 갱신")}</button><input type="search" id="taskSearch" aria-label="${tr("작업명·공책 내용 검색")}" placeholder="${tr("작업명·공책 내용 검색")}"></div></div><div id="taskResults"></div><section id="notebookSearchResults" hidden></section></section>`;
  }
  // Keep the search input mounted across live updates, including Korean IME composition.
  const search=$('#taskSearch');
  if(document.activeElement!==search) search.value=taskList(p.id).query;
  $('#projectListHeader').innerHTML=projectOverview(p);
  renderTaskResults(p.id);
}
function projectOverview(p){
  const n=counts(p.id), selected=taskList(p.id).group;
  const stats=['all',...taskGroups].map(k=>{
    const count=k==='all'?n.total:n[k], label=k==='all'?tr("전체"):tr(labels[k]);
    return `<button type="button" class="metric ${k}${count?'':' zero'}" data-action="filterTasks" data-id="${k}" aria-pressed="${tab==='tasks' && selected===k}"><b>${count}</b> ${label}</button>`;
  }).join('');
  const tabs=[["tasks",tr("작업 목록")],["decisions",tr("프로젝트 결정")],["references",tr("참고 폴더")],["repositories",tr("저장소")],["requests",tr("요청")]].map(([key,title])=>button("tab",title,`tab ${tab===key?"on":""}`,key)).join("");
  let body='';
  if(tab==="decisions"){
    body=decisionList(p);
  }else if(tab==="references"){
    body=referenceFolderList(p);
  }else if(tab==='repositories'){
    body=repositoryList(p);
  }else if(tab==='requests'){
    body='<section id="requestInbox"></section>';
  }
  return `<div class="crumb">${button("navigate",tr("사무실"),"","office")}${crumbSep}<span>${escape(p.name)}</span></div><div class="view-head"><div><div class="card-top"><h1>${escape(p.name)}</h1>${button("editDesk",tr("정보 수정"),"text-button","","pencil")}</div><p class="path">${escape(p.folder)}</p></div><div class="actions">${iconButton("settings",tr("AI 설정"),"sliders",{deskStyle:"secondary"})}${taskCreationButtons(tr("새 작업"))}</div></div>${goalSummary(p,tr("프로젝트 목표"))}<div class="stats">${stats}</div><div class="tabs" aria-label="${tr("프로젝트 보기")}">${tabs}</div>${body}`;
}

function decisionList(p){
  const list=state.decisions.filter(d=>d.projectId===p.id).slice().reverse();
  const rows=list.map(d=>{
    const source=d.sourceKind==='entry' && d.sourceEntryId && tasksById.has(d.sourceDeskId)
      ? `<button type="button" class="text-button" data-action="openRecord" data-id="${escape(d.sourceEntryId)}" data-desk="${escape(d.sourceDeskId)}" data-return-key="${escape(d.id)}">${tr('최초 채택 근거')}</button>`
      : `<span class="muted">${tr(d.sourceKind==='manual'?'직접 작성':'출처 미확인')}</span>`;
    return `<article class="block"><div class="card-top">${badge(d.withdrawn?tr("철회"):tr("적용 중"),d.withdrawn?"":"done")}<span class="time">${time(d.updatedAt||d.createdAt)}</span></div>${responseBody(d.text)}<div class="actions">${source}${d.withdrawn?"":button("editDecision",tr("수정"),"small",d.id)+button("withdraw",tr("철회"),"small",d.id)}</div></article>`;
  }).join("");
  return `<div class="section-head"><h2>${tr("프로젝트 결정")}</h2>${button("newDecision",tr("결정 기록"),"primary","","bookmark")}</div>${rows||`<p class="empty">${tr("등록한 프로젝트 결정이 없어요.")}</p>`}`;
}

function uncertainRunStatus(run){
  if(run?.status!=="uncertain") return "";
  return `<article class="block attention-block">${badge(tr("종료 확인 필요"),"attention")}<p>${tr("기존 실행의 종료 여부와 폴더 변경 내용을 확인해 주세요.")}</p>${button("resolve",tr("종료 상태 확인"),"small",run.id)}</article>`;
}

function taskView(t,p){
  const runs=all('runs',t.id).reverse();
  const [kind,text]=status(t.id,t.done);
  const canComplete=!t.deferredAt&&!active(last("runs"))&&!openQuestion()&& last("runs")?.status!=="uncertain";
  const deleteControl=iconButton("deleteTask",t.deleteReason?tr("일감 삭제 · {reason}",{reason:t.deleteReason}):tr("일감 삭제"),"trash",
    {deskStyle:"secondary",disabled:snapshotDesk!==t.id || t.deleteReason});
  const deferReason=!t.done && !t.deferredAt && t.deferReason;
  const drawerControl=t.done ? "" : iconButton(t.deferredAt?"restore":"defer",t.deferredAt?tr("책상에 꺼내기"):tr("서랍에 넣기"),
    t.deferredAt?"drawer-out":"drawer",{deskStyle:"secondary",disabled:deferReason || snapshotDesk!==t.id});
  const workFolder=t.repositoryId?`<p class="path task-folder">${escape(t.repositoryName)} · ${escape(t.folder)}</p>`:'';
  const heading = `<div class="crumb task-crumb"><div class="crumb-path">${button("navigate",tr("사무실"),"","office")}${crumbSep}${button("navigate",p.name,"",p.id)}${crumbSep}<strong>${tr("일감 책상")}</strong></div>
    <div class="crumb-actions">${drawerControl}${iconButton('exportNotebook',tr('공책 내보내기'),'export',{deskStyle:'secondary'})}${taskCreationButtons(tr("새 작업 추가"))}</div></div>${recordReturnButton()}
    <div class="view-head task-head"><div class="card-top"><h1>${escape(taskTitle(t))}</h1>${badge(text,kind)}${t.deferredAt?'':button("editDesk",tr("정보 수정"),"text-button","","pencil")}</div>
    <div class="actions">${t.deferredAt?"":iconButton("settings",tr("AI 설정"),"sliders",{deskStyle:"secondary"})}${deleteControl}${canComplete?iconButton("complete",t.done?tr("작업 다시 열기"):tr("완료 처리"),t.done?"refresh":"check",{deskStyle:"secondary"}):""}</div>${workFolder}</div>${taskGoalPanel(t)}`;
  if(t.deferredAt) return heading+`<div class="workbench"><section class="book-section">${notebook(t,runs)}</section></div>`;
  const hidden=state.globalSettings.seatCharactersHidden;
  const seats = `<section class="seat-section"><div class="section-head"><h2>${tr("작업 좌석")}</h2>
    <div class="actions">${t.owner?'':`<span class="cap">${tr("담당 AI를 선택하세요")}</span>`}<button type="button" class="desk-action secondary" data-action="toggleSeatCharacters" aria-expanded="${!hidden}" aria-label="${escape(hidden?tr("캐릭터 보이기"):tr("캐릭터 숨기기"))}">${icon(hidden?"eye":"eye-off")}</button>${hidden?'':iconButton("layout",tr("책상 배치"),"move",{deskStyle:"secondary"})}</div></div>${smallDesk(t,hidden)}${consensusMeter(last('runs'),t)}${runList(runs)}</section>`;
  return heading+`<div class="workbench">${seats}<section class="book-section">${uncertainRunStatus(runs[0])}${notebook(t,runs)}</section></div>`;
}

function taskContentScroller(){
  return $('.task-goals') && !matchMedia('(min-width:1180px)').matches ? '.workbench' : '#deskContent';
}
function readingPosition(){
  const book=$('.book-section');
  if(!book?.querySelector('.turn[data-live], [data-progress-seq]')) return null;
  const selector=matchMedia('(min-width:1180px)').matches?'.book-section':taskContentScroller();
  const pane=$(selector);
  const bounds=pane.getBoundingClientRect();
  if(book.getBoundingClientRect().top>=bounds.bottom) return null;
  const tail=book.querySelector('.turn[data-live] [data-progress-tail]');
  const edge=tail?.getBoundingClientRect().bottom;
  const anchor=[...book.querySelectorAll('[data-read-key]')].find(el=>{
    const rect=el.getBoundingClientRect();
    return rect.height && rect.bottom>bounds.top && rect.top<bounds.bottom;
  });
  const follow=edge>=bounds.top && edge<=bounds.bottom+1 && (!anchor || tail.closest('.turn')===anchor.closest('.turn'));
  if(!anchor && !follow) return null;
  return {pane:selector,key:anchor?.dataset.readKey,
    run:(follow?tail:anchor).closest('.turn').id, offset:(follow?edge:anchor.getBoundingClientRect().top)-bounds.top,
    tail:follow?tail.dataset.progressSeq:null};
}
function restoreReading(pos){
  if(!pos) return;
  const pane=$(pos.pane), card=document.getElementById(pos.run);
  if(!pane || !card) return;
  const bounds=pane.getBoundingClientRect();
  if(pos.tail){
    const tail=card.querySelector('[data-progress-tail]');
    if(tail){
      if(tail.dataset.progressSeq!==pos.tail) pane.scrollTop+=Math.max(0,tail.getBoundingClientRect().bottom-bounds.bottom);
      return;
    }
  }
  const original=!pos.tail && document.querySelector('[data-read-key="'+CSS.escape(pos.key)+'"]');
  const visible=original && original.getClientRects().length;
  const el=visible?original:card.querySelector('[data-outcome]') || card;
  pane.scrollTop+=el.getBoundingClientRect().top-bounds.top-(visible?pos.offset:Math.max(0,Math.min(pos.offset,bounds.height/2)));
}
function rememberActionFocus(){
  const element=document.activeElement;
  if(!element?.dataset.action || $("#modal").open)return;
  const {action,id,purpose,group}=element.dataset;
  const navProject=element.closest('[data-nav-project]')?.id;
  const rowId=element.closest('[data-row]')?.dataset.row;
  const sourceDesk=deskId, sourceTab=tab;
  return ()=>{
    if(deskId!==sourceDesk || tab!==sourceTab || $("#modal").open)return;
    const row=rowId && $(`[data-row="${CSS.escape(rowId)}"] .table-link`);
    const scope=document.getElementById(navProject) || document;
    const target=element.isConnected ? element : row || [...scope.querySelectorAll("[data-action]")].find(el=>
      el.dataset.action===action && el.dataset.id===id && el.dataset.purpose===purpose && el.dataset.group===group);
    target?.focus({preventScroll:true});
  };
}
function render(){
  renderedNotebook=null;
  if(!project()) deskId="office";
  const p=project(),task=currentTask();
  const previousGoals=$('.task-goals');
  const previousSummaryFocused=previousGoals?.querySelector('summary')===document.activeElement;
  const expanded=[...document.querySelectorAll("[data-entry][open]")].map(el=>el.dataset.entry);
  const restoreFocus=rememberActionFocus();
  const previousBook=$('.studio .notebook')?.getBoundingClientRect();
  const reading=task && visibleBook?.id===task.id?readingPosition():null;
  const scrollOffsets=new Map();
  if(task && visibleBook?.id===task.id){
    for(const selector of ['.book-section','.seat-section','.workbench','.flow ol','.task-goals ul']){
      const top=$(selector)?.scrollTop;
      if(top) scrollOffsets.set(selector,top);
    }
  }
  // Move the same player back into its seat so activity updates preserve the gesture.
  const actors = new Map([...document.querySelectorAll('#deskContent [data-seat-key]')].map(seat=>[seat.dataset.seatKey,seat.firstElementChild]));
  sidebar(p);
  savedBodies=new Map([...document.querySelectorAll('#deskContent [data-body]')].map(el=>[el.dataset.body,el]));
  placedBodies=new Map();
  try {
    if(p && !task){
      const key='desks.requests.'+p.id;
      if(tab==='requests')sessionStorage.setItem(key,'open');
      else sessionStorage.removeItem(key);
    }
    if(p && !task && tab==='tasks') renderProjectList(p);
    else $("#deskContent").innerHTML=!p?officeView():task?taskView(task,p):projectOverview(p);
  }
  finally { savedBodies=null; }
  requestView.mount(p, p && tasksOf(p.id));
  for(const slot of $("#deskContent").querySelectorAll('template[data-saved-body]')) slot.replaceWith(placedBodies.get(slot.dataset.savedBody));
  placedBodies=null;
  placeDesks($("#deskContent"),readLayout());
  const newBook=$('.studio .notebook');
  playSeats($('#deskContent'), actors);
  if(newBook && previousBook && visibleBook?.id===task?.id && visibleBook.owner!==task.owner && !matchMedia('(prefers-reduced-motion: reduce)').matches){
    const delta=previousBook.left-newBook.getBoundingClientRect().left;
    newBook.animate([{translate:delta+'px -6px'},{translate:'0 0'}],{duration:360,easing:'ease-out'});
  }
  visibleBook=task?{id:task.id,owner:task.owner}:null;
  for(const el of document.querySelectorAll("[data-entry]")) if(expanded.includes(el.dataset.entry)) el.open=true;
  const goals=$('.task-goals');
  if(goals && previousGoals?.dataset.task===task.id) {
    goals.open=previousGoals.open;
    if(previousSummaryFocused) goals.querySelector('summary').focus({preventScroll:true});
  }
  restoreFocus?.();
  updateComposer(task);updateOutput(task);announceConsensus(task);
  if(task && composerFocusDesk===task.id){
    composerFocusDesk=null;
    if(document.activeElement===$("#workspace")) $("#message").focus();
  }
  for(const [selector,top] of scrollOffsets) $(selector)?.scrollTo(0,top);
  restoreReading(reading);
  if(history.state?.entryId || pendingRecordReturn) queueMicrotask(restoreRecordLocation);
  syncProgress();
  document.title=(task?taskTitle(task):p?.name||tr("사무실"))+" · Desks";
  if(nativeNotifications){
    renderedSnapshot=state;
    renderedNotebook=task?.id;
    publishMiniBar();
  }
}
function field(label,html){ return `<label class="field">${escape(label)}${html}</label>`; }
function input(name,value="",attrs=""){ return `<input name="${name}" value="${escape(value)}" ${attrs}>`; }
function area(name,value="",attrs=""){ return `<textarea name="${name}" rows="4" ${attrs}>${escape(value)}</textarea>`; }
function options(items,selection){
  return items.map(([v,label])=>`<option value="${escape(v)}" ${v===selection?"selected":""}>${escape(label)}</option>`).join("");
}
function modal(title,content,label,fn,dismissLabel=tr("닫기"),shortcutScope=''){
  $("#modal").dataset.shortcutScope=shortcutScope;
  $("#modalTitle").textContent=title;$("#dialogContent").innerHTML=content;
  $("#exportCopy").hidden=true;$("#dismiss").hidden=false;
  $("#dismiss").textContent=dismissLabel;
  $("#dialogError").hidden=true;$("#confirm").textContent=label||"";$("#confirm").hidden=!label;$("#confirm").disabled=false;
  formAction=fn;
  if(!$("#modal").open){
    restoreDialogOpener=rememberActionFocus();
    $("#modal").showModal();
  }
  ($('#dialogContent input:not([type="radio"],[data-record-filter]), #dialogContent select, #dialogContent textarea')||$("#dismiss")).focus();
}
function confirmAction(title,message,label,fn){
  modal(title,`<p class="description">${escape(message)}</p>`,label,fn);
}
function showNotebookExport(entryId){
  const source=deskId;
  const check=(name,label,checked=false)=>`<label class="export-option"><input type="checkbox" name="${name}" ${checked?'checked':''}>${escape(tr(label))}</label>`;
  const options=(entryId?check('instruction','사용자 지시 포함',true):'')+
    check('files','변경 파일 목록',true)+check('progress','진행 설명')+check('activity','상세 활동');
  modal(tr(entryId?'답변 내보내기':'공책 내보내기'),`<fieldset class="export-options"><legend>${escape(tr('포함할 내용'))}</legend>${options}</fieldset>`,tr('파일로 저장'),async(form,action)=>{
    const data={deskId:source,...(entryId && {entryId}),files:form.has('files'),progress:form.has('progress'),activity:form.has('activity'),instruction:!entryId||form.has('instruction')};
    if(action==='copy'){
      const query=new URLSearchParams(Object.entries(data).map(([key,value])=>[key,typeof value==='boolean'?String(Number(value)):value]));
      const response=await fetch('/api/export?'+query,{cache:'no-store'});
      const result=await response.json();
      if(!response.ok)throw new Error(result.error || tr('공책을 내보내지 못했어요.'));
      await navigator.clipboard.writeText(result.markdown);
      toast(tr('Markdown을 복사했어요.'));
    }else{
      const result=await post('exportNotebook',data);
      if(result.path)toast(tr('저장했어요. {path}',{path:result.path}));
    }
  });
  $("#exportCopy").hidden=false;$("#dismiss").hidden=true;
}
function newProject(){
  modal(tr("프로젝트 만들기"),`<div class="picker">${field(tr("프로젝트 폴더"),input("folder","",`required maxlength=32768 placeholder="${tr("폴더 전체 경로")}"`))}${button("folder",tr("찾아보기"))}</div>${field(tr("프로젝트 이름"),input("name","",`maxlength=160 placeholder="${tr("폴더 이름 사용")}"`))}`,tr("만들기"),async f=>{
    const res=await post("createProject",{name:f.get("name"),folder:f.get("folder")});navigate(res.id);
  });
}
function referenceFolderList(p){
  const folders=p.referenceFolders||[];
  const rows=folders.map(f=>`<li class="reference-folder"><div><strong>${escape(f.name)}</strong><p class="path">${escape(f.path)}</p></div>
    <div class="actions">${button("editReferenceFolder",tr("수정"),"small",f.name)}${button("removeReferenceFolder",tr("목록에서 빼기"),"small",f.name)}</div></li>`).join("");
  return `<div class="section-head"><h2>${tr("참고 폴더")} <span class="muted">${folders.length}</span></h2>${button("addReferenceFolder",tr("참고 폴더 추가"),"primary","","plus")}</div>
    ${rows?`<ul class="reference-folders">${rows}</ul>`:`<p class="empty">${tr("등록한 참고 폴더가 없어요.")}</p>`}`;
}
function changeReferenceFolder(action,name){
  const p=project(), old=(p.referenceFolders||[]).find(f=>f.name===name);
  if(action!=="addReferenceFolder" && !old) return;
  function save(folder){
    const current=state.projects.find(item=>item.id===p.id).referenceFolders||[];
    const updated=current.slice();
    if(old){
      const index=current.findIndex(f=>f.name===old.name && f.path===old.path);
      if(index<0) throw new Error(tr("참고 폴더가 변경됐어요. 목록에서 다시 선택해 주세요."));
      if(folder) updated[index]=folder;
      else updated.splice(index,1);
    }else updated.push(folder);
    return post("updateDesk",{deskId:p.id,referenceFolders:updated,expectedReferenceFolders:current});
  }
  if(action==="removeReferenceFolder")
    return confirmAction(tr("참고 폴더 등록 해제"),tr("이 프로젝트의 참고 폴더 목록에서 ‘{name}’을 뺄까요?", {name:old.name}),tr("목록에서 빼기"),()=>save(null));
  modal(old?tr("참고 폴더 수정"):tr("참고 폴더 추가"),field(tr("표시 이름"),input("referenceName",old?.name,`required maxlength="160" placeholder="${tr("예: 기획 문서")}"`))+
    `<div class="picker">${field(tr("폴더 경로"),input("referencePath",old?.path,`required maxlength="32768" placeholder="${tr("폴더 전체 경로")}"`))}${button("folder",tr("찾아보기"))}</div>`,
    tr("저장"),f=>save({name:f.get("referenceName").trim(),path:f.get("referencePath").trim()}));
}
function editDesk(){
  const task=currentTask(),item=task||project(),kind=task?tr("작업"):tr("프로젝트");
  modal(tr("{kind} 정보 수정", {kind}),field(tr("{kind} 이름", {kind}),input("name",item.name,"required maxlength=160"))+
    field(tr("{kind} 목표 (선택)", {kind}),area("goal",item.goal||"","maxlength=100000")),tr("저장"),f=>{
      const changes={deskId:item.id};
      for(const field of ["name","goal"]){
        if(f.get(field)!==original.get(field)) changes[field]=f.get(field);
      }
      return post("updateDesk",changes);
    });
  const original=new FormData($("#dialogForm"));
}
function repositoryList(p){
  const base=`<li class="reference-folder"><div><strong>${tr("기본 폴더")}</strong><p class="path">${escape(p.folder)}</p></div></li>`;
  const rows=(p.repositories||[]).map(r=>{
    const type=r.type==='worktree'?'worktree':tr("별도 체크아웃");
    const version=[r.branch,r.commit?.slice(0,10)].filter(Boolean).join(' · ');
    const detail=version?type+' · '+tr("등록 시점 {version}",{version}):type;
    return `<li class="reference-folder"><div><strong>${escape(taskTitle(r))}</strong><p class="path">${escape(r.folder)}</p><small class="muted">${escape(detail)}</small></div>
      <div class="actions">${mergeRowAction(r)}${button("repositoryFollowup",tr("AI에게 추가 작업 맡기기"),"small",r.id)}${button("editRepository",tr("수정"),"small",r.id)}${button("removeRepository",tr("목록에서 빼기"),"small",r.id)}</div></li>`;
  }).join("");
  return `<div class="section-head"><h2>${tr("저장소")}</h2><div class="actions">${button("connectRepository",tr("기존 폴더 연결"))}${button("createWorktree",tr("worktree 추가"),"primary","","plus")}</div></div><ul class="reference-folders">${base}${rows}</ul>`+mergeCommandList(p);
}
function repositoryFields(r){
  return field(tr("저장소 이름"),input("name",r?.name,"required maxlength=160"))+
    field(tr("별명 (영문·숫자 1~3자)"),input("alias",r?.alias,'required minlength=1 maxlength=3 pattern="[A-Za-z0-9]{1,3}" autocomplete="off"'));
}
function repositoryFolder(label,folder=""){
  return `<div class="picker">${field(label,input("folder",folder,'required maxlength=32768'))}${button("folder",tr("찾아보기"))}</div>`;
}
async function changeRepository(action,id){
  const p=project(),projectId=p.id,r=p.repositories?.find(item=>item.id===id);
  if(action==='repositoryFollowup')return r && newTask(p,r);
  if(action==='removeRepository'){
    if(r)confirmAction(tr("저장소 등록 해제"),tr("‘{name}’을 새 작업의 선택 목록에서 제외합니다. 디스크의 폴더와 기존 공책은 유지됩니다.",{name:taskTitle(r)}),tr("목록에서 빼기"),()=>post(action,{projectId,repositoryId:id}));
    return;
  }
  if(action==='editRepository'){
    if(r)modal(tr("저장소 수정"),repositoryFields(r),tr("저장"),f=>post("updateRepository",{projectId,repositoryId:id,name:f.get("name"),alias:f.get("alias")}));
    return;
  }
  if(action==='connectRepository'){
    modal(tr("기존 폴더 연결"),repositoryFields()+field(tr("타입"),`<select name="type">${options([["checkout",tr("별도 체크아웃")],["worktree","worktree"]],"checkout")}</select>`)+repositoryFolder(tr("폴더 경로")),tr("연결"),f=>post(action,{projectId,...Object.fromEntries(f)}));
    return;
  }
  const response=await fetch("/api/repository-options?"+new URLSearchParams({projectId}),{cache:"no-store"});
  const refs=await response.json();
  if(!response.ok)throw new Error(refs.error||tr("Git 브랜치를 읽을 수 없어요."));
  if(project()?.id!==projectId || tab!=="repositories")return;
  const {head,branch,dirty,branches}=refs;
  const local=branches.filter(b=>!b.remote);
  const startOptions=[[head,`${branch||"HEAD"} · ${head.slice(0,10)}`],...branches.filter(b=>b.name!==branch).map(b=>[b.commit,`${b.name} · ${b.commit.slice(0,10)}`])];
  const folderBase=p.folder.replace(/[\\/]+$/,'');
  const suggestedPath=folderBase+"_worktree";
  let lastRequest,requestId;
  modal(tr("worktree 추가"),repositoryFields()+repositoryFolder(tr("생성할 위치"),suggestedPath)+
    field(tr("브랜치"),`<select name="mode">${options([["new",tr("새 브랜치 만들기")],["existing",tr("기존 브랜치 사용")]],"new")}</select>`)+
    field(tr("새 브랜치 이름"),input("newBranch","","required maxlength=1024 autocomplete=off"))+
    field(tr("시작 커밋"),`<select name="startPoint">${options(startOptions)}</select>`)+
    field(tr("사용할 브랜치"),`<select name="existingName" required>${options(local.map(b=>[b.name,b.name]))}</select>`)+
    (dirty?`<p class="form-hint">${tr("현재 폴더의 미커밋 변경은 새 worktree에 포함되지 않아요.")}</p>`:""),
    tr("worktree 만들기"),async f=>{
      const existingBranch=f.get("mode")==="existing";
      const data={projectId,name:f.get("name"),alias:f.get("alias"),folder:f.get("folder"),existingBranch,
        branch:f.get(existingBranch?"existingName":"newBranch"),...(!existingBranch && {startPoint:f.get("startPoint")})};
      const signature=JSON.stringify(data);
      if(lastRequest!==signature){requestId=crypto.randomUUID();lastRequest=signature;}
      const repository=await post("createWorktree",{...data,requestId});
      return ()=>modal(tr("‘{name}’ worktree를 만들었어요.",{name:taskTitle(repository)}),
        `<p class="path">${escape(repository.folder)}</p><p class="description">${tr("새 worktree에는 커밋된 파일만 들어 있어요. 서브모듈, .gitignore로 제외한 로컬 설정, 패키지 복원이 필요하면 AI에게 맡겨 주세요.")}</p>`,
        tr("AI에게 추가 작업 맡기기"),()=>()=>newTask(p,repository));
    });
  const form=$("#dialogForm").elements;
  let suggestion=suggestedPath;
  form.alias.oninput=()=>{
    if(form.folder.value!==suggestion)return;
    suggestion=folderBase+"_"+(/^[a-z0-9]{1,3}$/i.test(form.alias.value)?form.alias.value:"worktree");
    form.folder.value=suggestion;
  };
  const switchBranch=()=>{
    const existing=form.mode.value==="existing";
    for(const name of ["newBranch","startPoint","existingName"]){
      const hidden=name==="existingName"?!existing:existing;
      form[name].closest("label").hidden=hidden;
      form[name].disabled=hidden;
    }
  };
  switchBranch();form.mode.onchange=switchBranch;
}
function taskCreationButtons(taskLabel){
  return iconButton("newTask",taskLabel,"notebook-plus",{deskStyle:"primary"})+
    iconButton("newConversation",tr("새 대화 추가"),"chat-plus",{deskStyle:"primary"});
}
async function newConversation(){
  const origin=deskId,projectId=project().id,repositoryId=currentTask()?.repositoryId ?? null;
  if(conversationRequest?.origin!==origin){
    conversationRequest={origin,requestId:crypto.randomUUID()};
  }
  const task=await post("createConversation",{projectId,repositoryId,requestId:conversationRequest.requestId});
  conversationRequest=null;
  if(deskId===origin) navigate(task.id,"tasks",{focusComposer:true});
}
function folderField(p,repository){
  const folders=[["",tr("기본 폴더")],...(p.repositories||[]).map(r=>[r.id,taskTitle(r)])];
  return field(tr("작업 폴더"),repository?`<span>${escape(taskTitle(repository))}</span>`:
    `<select name="repositoryId">${options(folders,"")}</select>`)+ '<p class="path" id="selectedFolder"></p>';
}
function bindFolderPath(p,repository){
  const select=$('#dialogContent [name="repositoryId"]');
  const showPath=()=>{$("#selectedFolder").textContent=repository?.folder||p.repositories?.find(r=>r.id===select?.value)?.folder||p.folder;};
  if(select)select.onchange=showPath;
  showPath();
}
function newTask(p,followupRepository){
  const requestId=crypto.randomUUID(),followup=!!followupRepository;
  const aiFields=followup?field(tr("담당 AI"),`<select name="provider" required>${options(Object.entries(names).filter(([id])=>available(id)),readyProvider("codex"))}</select>`)+
    field(tr("작업 지시"),area("prompt","","required maxlength=200000")):field(tr("작업 목표 (선택)"),area("goal","","maxlength=100000"));
  modal(followup?tr("AI에게 추가 작업 맡기기"):tr("새 TaskDesk"),
    field(tr("작업 이름"),input("name","","required maxlength=160"))+folderField(p,followupRepository)+aiFields,followup?tr("작업 맡기기"):tr("작업 만들기"),async f=>{
      const repositoryId=followupRepository?.id||f.get("repositoryId")||null;
      const data={projectId:p.id,repositoryId,name:f.get("name"),goal:f.get("goal")||""};
      if(followup)data.followup={provider:f.get("provider"),prompt:f.get("prompt"),requestId};
      const res=await post("createTask",data);navigate(res.id);
    });
  bindFolderPath(p,followupRepository);
  if(followup && !Object.keys(names).some(available)){
    $("#confirm").disabled=true;
    $("#dialogError").textContent=tr("연결할 수 있는 AI가 없어요. AI 연결을 확인해 주세요.");
    $("#dialogError").hidden=false;
  }
}
function showDecision(old,suggestion="",sourceEntryId){
  const projectId=project().id;
  modal(old?tr("프로젝트 결정 수정"):tr("프로젝트 결정으로 기록"),field(tr("결정 내용"),area("text",old?.text??suggestion,"required maxlength=100000"))+`<p class="form-hint">${tr("이 프로젝트의 AI들이 다음 차례에 적용해요.")}</p>`,tr("저장"),f=>post("decide",{projectId,id:old?.id,text:f.get("text"),sourceEntryId}));
}
function savedModelSetting(id,provider,kind){
  return state.modelSettings.find(s=>s.deskId===id && s.provider===provider && s.kind===kind);
}
function summaryModelSetting(id){
  return savedModelSetting(id,'codex','buildSummary') ??
    {model:state.globalSettings.summaryModel,effort:state.globalSettings.summaryEffort};
}
function modelSettingsPanel(panel,id,provider,isProject){
  const meta=state.providers[provider]||{}, seat=state.seats.find(s=>s.deskId===id && s.provider===provider);
  const models=(meta.models||[]).map(m=>typeof m==='string'?m:m.id||m.model).filter(Boolean);
  const defaultLabel=tr('도구 기본값');
  const kinds=[['','좌석 기본값'],...Object.entries(modelKinds).filter(([kind])=>
    (kind!=='buildSummary' || provider==='codex') && (kind!=='mergeChecks' || isProject))];
  const columns=['호출 종류','모델','추론 강도','응답 속도'];
  const control=(name,label)=>`<label class="ai-setting-field"><span>${escape(tr(label))}</span><select name="${name}" aria-label="${escape(tr(label))}"></select></label>`;
  panel.innerHTML=(!meta.available?`<p class="form-hint">${escape(tr('{name} CLI를 설치하고 로그인한 뒤 연결을 다시 확인하세요.',{name:names[provider]}))}</p>`:'')+
    `<div class="ai-setting-columns" aria-hidden="true">${columns.map(label=>`<span>${escape(tr(label))}</span>`).join('')}</div>`+
    kinds.map(([kind,label])=>{
      const heading=`ai-setting-${provider}-${kind||'seat'}`;
      return `<section class="ai-setting-row" data-kind="${kind}" aria-labelledby="${heading}">
        <div class="ai-setting-title"><strong id="${heading}">${escape(tr(label))}</strong><small data-source ${kind?'':'hidden'}></small></div>
        <div class="ai-setting-model">${control('modelChoice','모델')}
          <label data-custom hidden><span class="visually-hidden">${escape(tr('모델 이름'))}</span>${input('model','','maxlength="128" placeholder="'+escape(tr('모델 이름'))+'"')}</label></div>
        ${control('effort','추론 강도')}
        ${kind?'':control('speed','응답 속도')}
        <p class="ai-setting-warning" hidden>${escape(tr('이 모델로 실행하려면 좌석 기본값에서 Fast를 해제하세요.'))}</p></section>`;
    }).join('');
  function fallback(kind,base){
    if(!kind) return base;
    if(kind==='buildSummary') return summaryModelSetting(id);
    if(kind==='mergeChecks') return {model:meta.defaultModel,effort:'low'};
    const model=base.model || meta.defaultModel;
    if(kind==='auto') return {model:provider==='claude'?'haiku':models.includes('gpt-6.1-terra')?'gpt-6.1-terra':model,effort:'low'};
    return {model,effort:base.effort};
  }
  const rows=[...panel.querySelectorAll('.ai-setting-row')].map(row=>{
    const kind=row.dataset.kind, saved=savedModelSetting(id,provider,kind);
    const choice=row.querySelector('[name=modelChoice]'),custom=row.querySelector('[name=model]');
    const effort=row.querySelector('[name=effort]'),speed=row.querySelector('[name=speed]');
    const source=saved?(isProject?'프로젝트 설정':'일감 설정'):kind==='buildSummary'?'Desks 전역 설정':
      ['auto','mergeChecks'].includes(kind)?'호출 기본값':'좌석 기본값';
    row.querySelector('[data-source]').textContent=tr(source);
    choice.innerHTML=options([['',!kind && meta.defaultModel?tr('CLI 추천 · {model}',{model:meta.defaultModel}):defaultLabel],
      ...models.map(model=>[model,model]),['@custom',tr('직접 입력')]],'');
    const selectedModel=()=>choice.value==='@custom'?custom.value.trim():choice.value;
    const value=()=>({provider,kind,model:selectedModel(),effort:effort.value,...(speed && {fast:speed.value==='fast'})});
    const resolvedModel=()=>selectedModel() || (kind?undefined:meta.defaultModel);
    const supportsFast=()=>meta.available && meta.fastModels?.includes(resolvedModel());
    let original;
    function updateModelFields(level,fast,keepSaved=false){
      custom.closest('label').hidden=choice.value!=='@custom';
      const model=resolvedModel();
      const info=(meta.models||[]).find(m=>typeof m==='object' && (m.id===model || m.model===model));
      const defaults=provider==='claude'?['low','medium','high','xhigh','max','ultracode']:['none','minimal','low','medium','high','xhigh','max','ultra'];
      const modelEfforts=Object.hasOwn(meta.modelEfforts ?? {},model)?meta.modelEfforts[model]:null;
      const levels=(modelEfforts || info?.efforts || (meta.efforts?.length?meta.efforts:defaults)).map(e=>typeof e==='string'?e:e.effort).filter(Boolean);
      if(keepSaved && level && !levels.includes(level)) levels.push(level);
      effort.innerHTML=options([['',defaultLabel],...levels.map(v=>[v,v])],level);
      if(speed){
        const supported=supportsFast();
        if(!supported && !keepSaved) fast=false;
        const unavailable=meta.fastModels?.includes('opus')?tr('Fast를 사용하려면 Opus 모델을 선택하세요'):tr('현재 모델의 Fast 지원 미확인');
        speed.innerHTML=options([['',supported || fast?defaultLabel:unavailable],...(supported || fast?[['fast',tr('Fast · 추가 사용량')]]:[])],fast?'fast':'');
        speed.disabled=!supported && !fast;
      }
    }
    function load(settings){
      const model=settings?.model??'', direct=model && !models.includes(model);
      choice.value=direct?'@custom':model;
      custom.value=direct?model:'';
      updateModelFields(settings?.effort??'',Boolean(settings?.fast),true);
      original=value();
    }
    load(saved ?? fallback(kind,seat ?? {}));
    const changed=()=>{
      const next=value();
      return next.model!==original.model || next.effort!==original.effort || next.fast!==original.fast ||
        (choice.value==='@custom' && !next.model);
    };
    const changedModel=()=>{updateModelFields(effort.value,speed?.value==='fast');updateRows(kind);};
    choice.onchange=custom.oninput=changedModel;
    effort.onchange=()=>updateRows(kind);
    if(speed) speed.onchange=()=>updateRows(kind);
    return {kind,saved,custom,choice,load,changed,value,warn(fast){
      row.querySelector('.ai-setting-warning').hidden=!(meta.available && fast && seatWorkKinds.includes(kind) && !supportsFast());
    }};
  });
  function updateRows(kind){
    const base=rows[0].value();
    for(const row of rows.slice(1)){
      if(kind==='' && !row.saved && !row.changed())row.load(fallback(row.kind,base));
      row.warn(base.fast);
    }
  }
  updateRows();
  return rows;
}
function showSettings(preferred){
  const id=deskId, isProject=project()?.id===id, keys=Object.keys(names);
  const hint=isProject?'새 일감은 생성할 때 이 설정을 복사해요. 병합 검증 추천은 다음 추천부터 적용해요.':'다음 지시부터 적용해요.';
  modal(tr(isProject?'프로젝트 AI 설정':'이 책상의 AI 설정'),`<div class="ai-settings">
    <div class="settings-tabs" role="tablist" aria-label="${escape(tr('AI 좌석'))}">
      ${keys.map(key=>`<button type="button" id="ai-tab-${key}" role="tab" aria-controls="ai-panel-${key}">${escape(names[key])}</button>`).join('')}
    </div><p class="form-hint ai-settings-hint">${escape(tr(hint))}</p>
    <div class="ai-settings-body">${keys.map(key=>`<section id="ai-panel-${key}" role="tabpanel" aria-labelledby="ai-tab-${key}" hidden></section>`).join('')}</div>
    ${isProject?`<div class="review-command-option">
      <input type="checkbox" id="claudeCommands" name="claudeCommands" aria-describedby="claudeCommandsHint"${project().claudeCommands?' checked':''}>
      <label for="claudeCommands">${escape(tr('Claude 검토 명령 실행을 허용'))}</label>
      <p class="form-hint" id="claudeCommandsHint">${escape(tr('켜면 이 프로젝트의 새 구현 합의에서 Claude 검토자가 격리된 사본으로 테스트와 재현 명령을 실행해도 되는지 묻지 않아요. 이미 진행 중인 구현 합의에는 적용되지 않아요.'))}</p>
    </div>`:''}
    </div>`,tr('저장'),async f=>{
    const changed=providers.flatMap(({rows})=>rows.filter(row=>row.changed()));
    const invalid=changed.find(row=>row.choice.value==='@custom' && !row.value().model);
    if(invalid){
      showProvider(invalid.value().provider);
      invalid.custom.focus();
      throw new Error(tr('직접 입력할 모델 이름을 적어 주세요.'));
    }
    if(isProject&&Boolean(f.get('claudeCommands'))!==Boolean(project().claudeCommands))
      await post('setProjectClaudeCommands',{projectId:id,allowed:Boolean(f.get('claudeCommands'))});
    if(changed.length)return post('setAiSettings',{deskId:id,settings:changed.map(row=>row.value())});
  });
  const providers=keys.map(key=>{
    const tab=$(`#ai-tab-${key}`),panel=$(`#ai-panel-${key}`);
    return {key,tab,panel,rows:modelSettingsPanel(panel,id,key,isProject)};
  });
  function showProvider(key){
    for(const {key:id,tab,panel} of providers){
      const selected=id===key;
      tab.setAttribute('aria-selected',String(selected));tab.tabIndex=selected?0:-1;
      panel.hidden=!selected;
    }
  }
  for(const [i,{key,tab}] of providers.entries()){
    tab.onclick=()=>showProvider(key);
    tab.onkeydown=ev=>{
      const next={ArrowLeft:(i+keys.length-1)%keys.length,ArrowRight:(i+1)%keys.length,Home:0,End:keys.length-1}[ev.key];
      if(next===undefined)return;
      ev.preventDefault();showProvider(keys[next]);providers[next].tab.focus();
    };
  }
  const selected=providers.find(({key})=>key===(preferred||readyProvider('codex'))) ?? providers[0];
  showProvider(selected.key);selected.tab.focus();
}
async function showArtifacts(entryId){
  const res=await fetch(`/api/entry?id=${encodeURIComponent(entryId)}`,{cache:"no-store"});
  if(!res.ok) throw new Error(tr("저장한 변경 내용을 열 수 없어요."));
  const {entry}=await res.json(), artifacts=entry.artifacts;
  if(!artifacts){toast(tr("이 차례에 저장된 변경본이 없어요."));return;}
  const files=(artifacts.files||[]).map(f=>`<details><summary>${escape(f.path)}</summary>${typeof f.diff==="string"?`<pre>${escape(f.diff)}</pre>`:`<h3>${tr("변경 전")}</h3><pre>${escape(f.before??tr("새 파일"))}</pre><h3>${tr("변경 후")}</h3><pre>${escape(f.after??tr("파일 삭제"))}</pre>`}</details>`).join("");
  modal(tr("저장된 변경 내용"),`<p class="form-hint">${escape(artifacts.note||tr("이 차례에 기록된 변경본이에요."))}</p>${files}`,null,null);
}
async function give(provider,purpose){
  const t=currentTask();
  const independentReview=purpose==='independentReview';
  if(independentReview)purpose='review';
  if(!t || t.deferredAt || !t.owner || t.owner===provider || !["review","implement"].includes(purpose)) return;
  if(!pickup || pickup.deskId!==deskId || pickup.owner!==t.owner || pickup.revision!==t.revision || pickup.refId!==reference()?.id){
    setHandoff(false);toast(tr("공책 내용이 달라졌어요. 최근 결과를 확인하고 다시 건네 주세요."));return;
  }
  if(!available(provider)){toast(tr("{name} CLI를 설치하고 로그인한 뒤 연결을 다시 확인하세요.", {name:names[provider]}));return;}
  if(active(last("runs")) || t.done){toast(tr("실행 상태를 먼저 확인해 주세요."));return;}
  const ref=reference();if(!ref){toast(tr("건넬 결과가 아직 없어요."));return;}
  const q=openQuestion(),data={deskId,provider,purpose,requestId:crypto.randomUUID(),refId:ref.id,expectedOwner:t.owner,revision:t.revision,
    ...(independentReview?{independentReview:true}:{}),
    prompt:purpose==="review"?tr("공책의 대상 결과를 원래 지시와 참고 자료에 비추어 리뷰해 주세요."):tr("공책의 설계안과 리뷰 내용을 바탕으로 구현하고 변경 내용과 검증 결과를 남겨 주세요.")};
  async function send(){await post("submit",data);handoff=false;await refresh(true);}
  const held=heldInstructions();
  if(q || held.length){
    if(q)data.cancelQuestionId=q.id;
    data.cancelHeld=held.map(m=>m.id);
    confirmAction(tr("대기 요청 취소 후 건네기"),[q?.text,...held.map(m=>m.text)].filter(Boolean).join('\n'),tr("취소 후 건네기"),send);
  }else await send();
}
function setHandoff(on,focus=false){
  handoff=on;pickup=on?{deskId,revision:currentTask()?.revision,owner:currentTask()?.owner,refId:reference()?.id}:null;
  $(".tabletop")?.classList.toggle("handoff",on);
  const toggle=$('.boardbar [data-action="handoff"]');if(toggle) toggle.textContent=on?tr("건네기 취소"):tr("공책 건네기");
  // Start on the side-effect-free choice: Enter must not launch a run by accident.
  if(focus && on) ($('.place')||$('.drop'))?.focus();
}
async function action(el){
  const {action,id,purpose}=el.dataset;
  if(action==='requestSource' || action==='requestShareBook' || action==='requestReject'){
    const task=currentTask();
    if(task?.externalRequest)action==='requestReject'?requestView.openReject(task):requestView.openBook(task,action==='requestShareBook');
    return;
  }
  if(action==='setTaskGoalDone'){
    await post(action,{deskId,goalId:id,done:el.getAttribute('aria-checked')==='false'});
    return refresh(true);
  }
  if(action==='viewImage'){
    const thumbnail=el.querySelector('img');
    modal(thumbnail.alt,`<img class="attachment-original" src="${escape(thumbnail.src)}" alt="${escape(thumbnail.alt)}">`,null,null);
    // A desk update can replace the thumbnail while the dialog is open.
    $('#modal').addEventListener('close',()=>{
      $(`[data-action="viewImage"][data-id="${CSS.escape(id)}"]`)?.focus({preventScroll:true});
    },{once:true});
    return;
  }
  if(action==='toggleSeatCharacters') return setSeatCharactersHidden(el.getAttribute('aria-expanded')==='true');
  if(action==='layout') return editLayout();
  if(action==='entryCopy'){
    const entry=state.entries.find(e=>e.id===id && e.deskId===deskId);
    if(!entry)return;
    await navigator.clipboard.writeText(entry.text);
    el.innerHTML=icon('check')+escape(tr('복사됨'));
    clearTimeout(el.copyTimer);
    el.copyTimer=setTimeout(()=>{el.innerHTML=icon('copy')+escape(tr('복사'));},1500);
    return toast(tr('Markdown을 복사했어요.'));
  }
  const share=el.closest('.entry-share[open]');
  if(share){
    share.open=false;
    share.querySelector('summary').focus({preventScroll:true});
  }
  if(action==='exportNotebook' || action==='entryExport')return showNotebookExport(id);
  if(action==='copyRecordRef'){
    const label=taskTitle(currentTask())+' › '+tr('답변');
    await navigator.clipboard.writeText(notebookReferenceInput({label,deskId,entryId:id}));
    return toast(tr('이 기록의 참조를 복사했어요.'));
  }
  if(action==='openRecord'){
    if(el.closest('#modal'))$('#modal').close();
    return navigate(el.dataset.desk,'tasks',{entryId:id,stepPart:el.dataset.stepPart,returnKey:el.dataset.returnKey});
  }
  if(action==='backToRecords' || (action==='navigate' && currentTask() && id===project()?.id && history.state?.origin==='tasks')) return history.back();
  if(action==='moreNotebookMatches'){
    const search=taskList(deskId).bodySearch;
    if(search && !search.loading){
      const loading=fetchNotebookResults(deskId,search);
      renderNotebookResults(deskId);
      return loading;
    }
    return;
  }
  if(action==="navigate") return navigate(id);
  if(action==="openRepositories") return navigate(id,"repositories");
  if(action==='toggleProject'){
    const opening=el.getAttribute('aria-expanded')==='false';
    localStorage.setItem(projectNavKey(id),opening?'open':'closed');
    if(opening) navigate(id,rememberedTab(id),{keepNavOpen:true});
    else sidebar(project());
    $(`#navigation [data-action="toggleProject"][data-id="${CSS.escape(id)}"]`).focus({preventScroll:true});
    return;
  }
  if(action==='allInGroup' || action==='filterTasks'){
    pendingRecordReturn=null;
    const projectId=action==='allInGroup'?el.closest('[data-nav-project]').dataset.navProject:project().id;
    const list=taskList(projectId);
    Object.assign(list,{group:id,page:1,order:null,top:0,paneTop:0,returnRow:null});
    if(action==='allInGroup'){
      list.query='';
      return navigate(projectId,'tasks');
    }
    tab='tasks';
    render();
    return;
  }
  if(action==='listPage' || action==='refreshTaskOrder'){
    const list=taskList(deskId);
    if(action==='refreshTaskOrder'){
      list.order=null;list.page=1;
      clearTimeout(list.bodySearch?.timer);list.bodySearch=null;
    }
    else list.page+=id==='next'?1:-1;
    renderTaskResults(deskId);
    $('#projectTaskList h2').focus();
    $('#projectTaskList h2').scrollIntoView({block:'nearest'});
    return;
  }
  if(action==='toggleGroup'){
    const key=navGroupKey(id,el.dataset.group);
    if(el.getAttribute('aria-expanded')==='true') localStorage.removeItem(key);
    else localStorage.setItem(key,'open');
    sidebar(project());
    $(`#navigation .nav-disclosure[data-id="${CSS.escape(id)}"][data-group="${el.dataset.group}"]`).focus({preventScroll:true});
    return;
  }
  if(action==="tab"){
    if(history.state?.entryId){
      if(id===history.state.origin) return history.back();
      return navigate(deskId,id);
    }
    tab=id;pendingRecordReturn=null;
    history.replaceState({tab},'');render();return;
  }
  if(action==="newProject") return newProject();
  if(action==="folder"){
    const input=el.closest(".picker").querySelector("input");
    const path=await post("folder",{});
    if(path && $("#modal").open && input.isConnected) input.value=path;
    return;
  }
  if(["addReferenceFolder","editReferenceFolder","removeReferenceFolder"].includes(action)) return changeReferenceFolder(action,id);
  if(action.startsWith('worktreeMerge'))return mergeView.action(action,id,el);
  if(["createWorktree","connectRepository","editRepository","removeRepository","repositoryFollowup"].includes(action))return changeRepository(action,id);
  if(action==="newTask") return newTask(project());
  if(action==="newConversation") return newConversation();
  if(action==="editDesk") return editDesk();
  if(action==="adopt"){
    const entry=state.entries.find(e=>e.id===id);
    if(entry) return showDecision(null,entry.text,entry.id);
    return;
  }
  if(action==="settings") return showSettings(id);
  if(action==="designDetail") return showDesignStep(id);
  if(action==='reviewRecord') return showReviewRecord(id);
  if(action==='buildDiffFile'){
    const [runId,recordId,compare]=id.split('/'),f=await buildData(runId,recordId,{path:el.dataset.path,compare});
    return modal(el.dataset.path,'<pre>'+escape(f.diff||tr("변경 없음"))+'</pre>');
  }
  if(action==='buildFile'){
    const [runId,recordId]=id.split('/'),file=await buildData(runId,recordId,{path:el.dataset.path});
    const bytes=Uint8Array.from(atob(file.content),c=>c.charCodeAt(0));
    return modal(file.name,bytes.includes(0)?'<p>'+ tr("바이너리 · {bytes} 바이트", {bytes:bytes.length}) +'</p>':'<pre>'+escape(new TextDecoder().decode(bytes))+'</pre>');
  }
  if(action.startsWith('build'))return buildCommand(action,id);
  if(action==="ledger") return showLedger(id);
  if(action==="designChoice") { const answer=el.closest('fieldset').querySelector('textarea');answer.value=id;answer.focus();return; }
  if(action==="move") return moveBook(id);
  if(action==="flow"){document.getElementById('turn-'+id)?.scrollIntoView({block:'start'});return;}
  if(action==='apiCost')return showApiCost(id);
  if(["activity","output","skills"].includes(action)){openOutput(id,action);return;}
  if(action==="closeOutput"){openOutput(null);return;}
  if(action==="discard"){await post('discard',{id});await refresh(true);return;}
  if(action==="reuse"){const e=state.entries.find(e=>e.id===id);if(e){const d=draft();d.text=[d.text,e.text].filter(Boolean).join('\n');$('#message').value=d.text;updateComposer(currentTask());$('#message').focus();}return;}
  if(action==='choice'){
    const task=currentTask(),q=openQuestion(),d=draft();
    if(!task || !q || q.id!==el.closest('[data-question]').dataset.question || d.sending) return;
    d.sending=true;
    updateComposer(task);
    try{await post('answer',{questionId:q.id,text:id,purpose:answerPurpose(q)});}
    finally{
      await refresh(true);
      d.sending=false;
      if(task.id===deskId) updateComposer(currentTask());
    }
    return;
  }
  if(action==="retryFile"){const d=draft(),target=d.groupAttachments||d,f=target.files.find(f=>f.key===id);if(!d.sending&&f?.source){target.files=target.files.filter(item=>item!==f);await attachFiles([f.source]);}return;}
  if(action==="removeFile"){
    const owner=deskId,d=draft(owner),target=d.groupAttachments||d,file=target.files.find(f=>f.key===id);
    if(d.sending||!file)return;
    if(file.id)await post('removeUpload',{deskId:owner,id:file.id});
    target.files=target.files.filter(f=>f!==file);
    if(owner===deskId)updateComposer(currentTask());else saveDraft(owner);
    return;
  }
  if(action==="newDecision") return showDecision();
  if(action==="editDecision") return showDecision(state.decisions.find(d=>d.id===id));
  if(action==="withdraw"){
    const projectId=project().id;
    return confirmAction(tr("프로젝트 결정 철회"),tr("다음 차례에 이 결정이 철회됐다고 AI에게 전달해요."),tr("철회"),()=>post("decide",{projectId,id,withdraw:true}));
  }
  if(action==="handoff"){setHandoff(!handoff,true);return;}
  if(action==="drop") return give(id,purpose);
  if(action==="artifacts") return showArtifacts(id);
  if(action==="defer" || action==="restore"){
    const task=currentTask(),deferred=action==="defer",d=draft();
    const change=form=>post("defer",{deskId:task.id,revision:task.revision,deferred,drawerNote:form?.get("drawerNote")?.trim()||""});
    const unsent=d.text || d.files.length || d.groupAttachments?.files.length;
    if(deferred && (unsent || task.externalRequest)){
      const hint=unsent?`<p class="description">${tr("보내지 않은 글은 이 창에 보관되고, 보내지 않은 첨부는 7일 뒤 정리돼요.")}</p>`:'';
      const note=task.externalRequest?field(tr("서랍 사유 (선택)"),area("drawerNote","","maxlength=10000")):'';
      return modal(tr("서랍에 넣기"),hint+note,tr("서랍에 넣기"),change,tr("계속 작성하기"));
    }
    await change();await refresh(true);return;
  }
  if(action==="deleteTask"){
    const task=currentTask();
    return confirmAction(tr("일감 삭제"),tr("‘{name}’ 일감과 공책 기록을 삭제할까요? 삭제하면 복구할 수 없어요. 프로젝트 폴더의 파일은 보존돼요.",{name:taskTitle(task)}),tr("일감 삭제"),async()=>{
      await post("deleteTask",{deskId:task.id});
      clearDraft(task.id);
      return ()=>{
        history.replaceState({tab:'tasks'},'',`${location.pathname}#${encodeURIComponent(task.projectId)}`);
        navigate(task.projectId,'tasks',{fromHistory:true});
      };
    });
  }
  if(action==="complete"){
    const t=currentTask(),held=heldInstructions();
    if(t.externalRequest && !t.done && !t.deferredAt)return requestView.openComplete(t,held.map(m=>m.id),held.map(m=>m.text).join('\n'));
    const save=()=>post("complete",{deskId:t.id,done:!t.done,cancelHeld:held.map(m=>m.id)});
    if(held.length&&!t.done)return confirmAction(tr("보류 지시 취소 후 완료"),held.map(m=>m.text).join('\n'),tr("취소 후 완료"),save);
    await save();await refresh(true);return;
  }
  if(action==="cancel") return confirmAction(tr("실행 중단"),tr("현재 요청을 중단해요. 이미 수정한 파일과 공책 기록은 남아요."),tr("중단"),()=>post("cancel",{runId:id}));
  if(action==="resolve") return confirmAction(tr("종료 상태 확인"),tr("기존 CLI 실행이 끝났고 프로젝트 파일의 변경 내용을 확인했나요? 확인하면 다음 작업이 수정 차례를 받을 수 있어요."),tr("확인했어요"),()=>post("resolve",{runId:id}));
}
document.addEventListener('input',ev=>{
  if(ev.target.id!=='taskSearch') return;
  pendingRecordReturn=null;
  Object.assign(taskList(deskId),{query:ev.target.value,page:1,order:null});
  renderTaskResults(deskId);
});
let notebookAudio;
function playNotebookAudio(link){
  notebookAudio?.pause();
  const url=new URL(link.href);
  const player=new Audio(url.href);
  notebookAudio=player;
  async function reveal(){
    if(notebookAudio!==player) return;
    notebookAudio=null;
    try{
      await post('revealAudio',{projectId:url.searchParams.get('projectId'),deskId:url.searchParams.get('deskId'),path:url.searchParams.get('path'),
        ...(url.searchParams.has('root') && {root:url.searchParams.get('root')})});
      toast(tr("재생할 수 없어 탐색기에서 파일 위치를 열었어요."));
    }catch(error){toast(error.message);}
  }
  player.addEventListener('error',reveal,{once:true});
  player.addEventListener('ended',()=>{if(notebookAudio===player) notebookAudio=null;},{once:true});
  player.play().catch(reveal);
}
document.addEventListener('error',ev=>{
  if(ev.target instanceof HTMLImageElement && ev.target.classList.contains('notebook-image'))ev.target.hidden=true;
},true);
const markdownPreview=$('#markdownPreview');
const markdownFrame=markdownPreview.querySelector('iframe');
$('#closeMarkdownPreview').onclick=()=>markdownPreview.close();
markdownPreview.onclose=()=>markdownFrame.removeAttribute('src');
// Images, PDFs and audio keep their own browser handling; other project files follow the file opener setting.
const mediaFile=/\.(png|jpe?g|gif|webp|pdf|wav)$/i;
function runExecutableLink(ev,url){
  if(ev.defaultPrevented || !ev.isTrusted || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey ||
    url.origin!==location.origin || url.pathname!=='/api/project-file')return false;
  const params=url.searchParams, projectId=params.get('projectId'), path=params.get('path'), root=params.get('root');
  if(projectId!==project()?.id || !/\.exe$/i.test(path||'') || (root!=null && root!=='project'))return false;
  ev.preventDefault();
  void post('runProjectFile',{projectId,deskId:params.get('deskId'),path,root}).catch(error=>toast(error.message));
  return true;
}
markdownFrame.onload=()=>{
  markdownFrame.contentDocument?.addEventListener('click',ev=>{
    const link=ev.target.closest('a[href]');
    if(link)runExecutableLink(ev,new URL(link.href));
  });
  // Keep the table of contents and linked files inside the reader. Media opens separately.
  for(const link of markdownFrame.contentDocument?.querySelectorAll('a[href]') || []){
    const url=new URL(link.href);
    if(url.pathname==='/api/project-file' && mediaFile.test(url.searchParams.get('path')||'')){
      link.target='_blank';
      link.rel='noopener noreferrer';
    }
  }
};
document.addEventListener('toggle',ev=>{
  const share=ev.target;
  if(!share.matches('.entry-share[open]'))return;
  const menu=share.querySelector('.entry-share-menu');
  const anchor=share.getBoundingClientRect();
  const book=share.closest('.book-section').getBoundingClientRect();
  const pane=$('#deskContent').getBoundingClientRect();
  const bottom=Math.min(innerHeight,book.bottom,pane.height?pane.bottom:innerHeight);
  share.classList.toggle('align-end',anchor.left+menu.offsetWidth>Math.min(book.right,innerWidth));
  share.classList.toggle('open-up',anchor.bottom+4+menu.offsetHeight>bottom && anchor.top-menu.offsetHeight>=Math.max(book.top,pane.top));
},true);
document.addEventListener('keydown',ev=>{
  const share=ev.key==='Escape' && ev.target.closest('.entry-share[open]');
  if(share){
    share.open=false;
    share.querySelector('summary').focus();
    ev.preventDefault();
  }
});
document.addEventListener('focusin',ev=>{
  const open=$('.entry-share[open]');
  if(open && !open.contains(ev.target))open.open=false;
});
const actionAvailable=el=>!busy && !el.disabled;
document.addEventListener("click",async ev=>{
  const openShare=$('.entry-share[open]');
  if(openShare && !openShare.contains(ev.target))openShare.open=false;
  const link=ev.target.closest('a[href]');
  if(link?.hasAttribute('data-request-source'))return;
  if(link && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && !ev.altKey){
    if(link.hasAttribute('data-notebook-audio')){
      ev.preventDefault();
      playNotebookAudio(link);
      return;
    }
    const url=new URL(link.href), path=url.searchParams.get('path'), projectId=url.searchParams.get('projectId');
    if(runExecutableLink(ev,url))return;
    if(url.origin===location.origin && url.pathname==='/api/project-file' && projectId===project()?.id && path && !mediaFile.test(path)){
      ev.preventDefault();
      const {fileOpenerRules:rules={},markdownOpener}=state.globalSettings, extension=path.match(/\.([^./\\]+)$/)?.[1].toLowerCase();
      const app=extension && Object.hasOwn(rules,extension)?rules[extension]:markdownOpener;
      if(app==='desks'){
        markdownFrame.src=url.href;
        markdownPreview.showModal();
      }else{
        try{await post('openMarkdown',{app,projectId,deskId:url.searchParams.get('deskId'),path,line:url.searchParams.get('line'),hash:url.hash,
          ...(url.searchParams.has('root') && {root:url.searchParams.get('root')})});}
        catch(error){toast(error.message);}
      }
      return;
    }
  }
  const el=ev.target.closest("[data-action]");
  if(!el){
    const row=ev.target.closest("[data-row]");if(row) navigate(row.dataset.row);
    return;
  }
  if(!actionAvailable(el) || (el.dataset.action==='newConversation' && ev.detail>1)) return;
  busy=true;
  const parentRecord=el.closest('#dialogContent') && ['buildCompare','buildFile','buildRecord','buildDiffFile'].includes(el.dataset.action)
    ? {title:$('#modalTitle').textContent,nodes:[...$('#dialogContent').childNodes],scope:$('#modal').dataset.shortcutScope,scroll:$('#modal').scrollTop,button:el}:null;
  try{
    await action(el);
    if(parentRecord && $('#modal').open){recordHistory.push(parentRecord);$('#recordBack').hidden=false;$('#modal').scrollTop=0;}
  }
  catch(error){toast(error.message);}
  finally{busy=false;}
});
$("#addProject").onclick=newProject;
$("#reprobe").onclick=async()=>{
  $("#reprobe").disabled=true;
  try{await post("reprobe",{});await Promise.all([refresh(true),refreshUsage(true)]);toast(tr("연결과 주간 사용량을 다시 확인했어요."));}
  catch(error){toast(error.message);}
  finally{$("#reprobe").disabled=false;}
};
const requestView=bindRequestView({post,modal,field,area,options,button,stamp,toast,folderField,bindFolderPath,
  project,openTask:async id=>{await refresh(true);navigate(id);}});
const mergeView=bindWorktreeMerge({modal,post,project,refresh,navigate,providers:()=>state.providers});
$("#dialogForm").addEventListener("submit",async ev=>{
  ev.preventDefault();
  if(mergeView.isOpen()){await mergeView.submit();return;}
  if(!formAction || $("#confirm").disabled) return;
  $("#confirm").disabled=true;$("#exportCopy").disabled=true;$("#dismiss").disabled=true;$("#closeDialog").disabled=true;$("#dialogError").hidden=true;
  let next;
  try{
    next=await formAction(new FormData(ev.currentTarget),ev.submitter?.value);
  }
  catch(error){$("#dialogError").textContent=error.message;$("#dialogError").hidden=false;return;}
  finally{$("#confirm").disabled=false;$("#exportCopy").disabled=false;$("#dismiss").disabled=false;$("#closeDialog").disabled=false;}
  $("#modal").close();
  restoreDialogOpener?.();
  restoreDialogOpener=undefined;
  if(typeof next==="function")next();
  await refresh(true);
});
$("#dismiss").onclick=$("#closeDialog").onclick=()=>{if(!mergeView.interceptClose())$("#modal").close();};
const recordHistory=[];
$('#recordBack').onclick=()=>{
  const previous=recordHistory.pop();
  if(!previous)return;
  $('#modalTitle').textContent=previous.title;
  $('#modal').dataset.shortcutScope=previous.scope;
  $('#dialogContent').replaceChildren(...previous.nodes);
  $('#recordBack').hidden=!recordHistory.length;
  previous.button.focus({preventScroll:true});$('#modal').scrollTop=previous.scroll;
};
$('#dialogContent').addEventListener('input',ev=>{
  const box=ev.target.closest('[data-record-filter]');if(!box)return;
  const query=box.value.trim().toLowerCase();let shown=0;
  for(const row of box.parentElement.querySelectorAll('.rv-files > li')){row.hidden=!!query&&!row.dataset.name.includes(query);shown+=!row.hidden;}
  box.parentElement.querySelector('.rv-empty').hidden=shown>0;
});
// Enter in the filter must not submit the dialog form.
$('#dialogContent').addEventListener('keydown',ev=>{if(ev.key==='Enter'&&ev.target.matches('[data-record-filter]'))ev.preventDefault();});
$('#modal').addEventListener('close',()=>{recordHistory.length=0;$('#recordBack').hidden=true;});
$("#modal").addEventListener("cancel",ev=>{if($("#dismiss").disabled || mergeView.interceptClose()) ev.preventDefault();});
document.addEventListener("dragstart",ev=>{
  const book=ev.target.closest(".notebook[draggable=true]");
  if(!book) return;
  dragging=true;setHandoff(true);
  ev.dataTransfer.setData("text/plain",deskId);ev.dataTransfer.effectAllowed="move";
});
// A button's seat stays highlighted while the pointer is anywhere on it, so moving between buttons and the gaps never flickers.
const dropTargets='.drop,.place,[data-seat]';
const clearOver=keep=>document.querySelectorAll('.drop.over,.place.over,[data-seat].over').forEach(el=>{if(!keep.includes(el))el.classList.remove("over");});
document.addEventListener("dragover",ev=>{
  if(!dragging) return;
  const t=ev.target.closest(dropTargets),seat=t?.closest("[data-seat]");
  clearOver([t,seat]);
  if(!t) return;
  ev.preventDefault();ev.dataTransfer.dropEffect="move";t.classList.add("over");seat?.classList.add("over");
});
document.addEventListener("dragleave",ev=>{if(!ev.relatedTarget?.closest?.(".studio"))clearOver([]);});
document.addEventListener("drop",async ev=>{
  const t=ev.target.closest(".drop,.place,[data-seat]");
  if(!dragging||!t) return;
  ev.preventDefault();
  if(busy||ev.dataTransfer.getData("text/plain")!==deskId) return;
  busy=true;
  try{if(t.dataset.purpose) await give(t.dataset.id,t.dataset.purpose);else await moveBook(t.dataset.seat || t.dataset.id,pickup);}
  catch(error){toast(error.message);}
  finally{busy=false;}
});
document.addEventListener("dragend",()=>{dragging=false;handoff=false;render();});
document.addEventListener("keydown",ev=>{if(ev.key==="Escape" && handoff){setHandoff(false);$(".notebook")?.focus();}});

const {draft,saveDraft,clearDraft,prepareReload}=createComposerDrafts(()=>deskId);
let composingDesk,output=null;
function currentCallModel(run,provider){
  const model=run?.workModels?.[provider];
  return model===undefined?'':model||tr('CLI 기본 모델');
}

const buildInfo=id=>(state.builds||[]).find(b=>b.runId===id);
function buildAttention(b){return b&&['question','drift','blocked','start','unresolved'].includes(b.phase);}
function buildReference(d){
  return all('entries',deskId).find(e=>e.id===(d.designRef||d.buildRef));
}
function buildRecipient(b){
  if(!b||b.stopRequested)return null;
  return b.phase==='question'&&!b.questionKind?{action:'answer',questionId:b.questionId,runId:b.runId}:{action:'instruct',runId:b.runId};
}
function canStartDesignBuild(task){
  const run=last('runs',task.id);
  return task.owner && characters.every(available) && !task.done && !task.deferredAt &&
    !openQuestion(task.id) && !active(run) && run?.status!=='uncertain';
}
async function openBuildStart(refId){
  const task=currentTask(),d=draft();
  if(!task||!canStartDesignBuild(task)||d.sending||d.retry?.uncertain)return;
  d.sending=true;
  updateComposer(task);
  try{
    await post('startBuild',{deskId:task.id,provider:task.owner,expectedOwner:task.owner,revision:task.revision,
      refId,fromDesign:true,scope:'implement',prompt:tr("채택한 설계를 구현해 주세요."),
      requestId:'design-build:'+refId+':'+task.revision});
  }finally{
    d.sending=false;
    await refresh(true);
    if(task.id===deskId)updateComposer(currentTask());
  }
}
function buildScopeChanges(runId,row,title=''){
  if(!row.version)return '';
  const label=key=>escape([title,tr(key)].filter(Boolean).join(' · '));
  if(!row.outsidePaths)return '<p><small>'+label('편집 범위 미지정')+'</small></p>';
  const group=(paths,key,mode)=>paths?.length?'<div class="record-group"><strong>'+label(key)+'</strong><ul>'+paths.map(n=>'<li><button type="button" class="small" data-action="buildDiffFile" data-id="'+
    escape(runId+'/'+row.version+'/'+mode)+'" data-path="'+escape(n)+'">'+escape(n)+'</button></li>').join('')+'</ul></div>':'';
  return group(row.outsidePaths,'편집 범위 밖 변경','writer')+group(row.uncertainPaths,'범위 밖 파일의 편집 주체 확인 필요 · 원래 적용 제안 보기','proposal');
}
function buildSummaryCard(b){
  if(!['done','unresolved','cancelled'].includes(b.phase))return '';
  const s=b.summary,result=s?.result,settings=summaryModelSetting(deskId),{model,effort}=settings;
  const source=tr(settings.kind?'일감 설정':'Desks 전역 설정');
  const label=(m,e)=>[m||tr('도구 기본값'),e||tr('도구 기본값')].join(' · ');
  const pending=['running','queued'].includes(s?.status);
  const changed=result&&(s.resultModel!==model||s.resultEffort!==effort);
  const done=b.phase==='done';
  if(!done && currentTask()?.deferredAt && !s)return '';
  const action=currentTask()?.deferredAt?'':!s?tr(done?"완료 보고 작성하기":"합의 과정 요약하기"):s.status==='failed'?tr("요약 다시 시도"):
    !pending&&result&&!result.title?tr("새 형식으로 다시 작성"):!pending&&changed?tr("현재 설정으로 다시 요약"):'';
  const list=items=>items.map(text=>'<li>'+escape(text)+'</li>').join('');
  const titles=b.approved.map(u=>u.title).filter(Boolean);
  const heading=result?.title||(done&&titles.length===1?titles[0]:tr(done?"구현 완료":"합의 과정 요약"));
  return `<section class="build-summary${done?'':' build-closing'}"><header${done?' class="build-complete-heading"':''}><h3>${escape(heading)}</h3>`+
    (done?badge(tr("완료"),'done'):'')+
    (!done&&result?'<small>'+escape(label(s.resultModel,s.resultEffort))+'</small>':'')+'</header>'+
    (done&&!result?.title&&titles.length>1?`<h4>${tr("끝낸 작업")}</h4><ul>`+list(titles)+'</ul>':'')+
    (result&&(!done||result.title)?`<h4>${tr("달라진 점")}</h4><p>`+escape(result.overview)+'</p>':'')+
    (result?.title?`<h4>${tr("확인한 결과")}</h4>`+
      (result.checks.length?'<ul>'+list(result.checks)+'</ul>':`<p>${tr("기록된 확인 결과가 없어요.")}</p>`):'')+
    (result?.remaining.length?`<h4>${tr("남은 확인 사항")}</h4><ul>`+list(result.remaining)+'</ul>':'')+
    (!done&&result?.steps?'<ol>'+list(result.steps)+'</ol>':'')+
    (pending?'<p role="status">'+escape(label(s.model,s.effort))+' · '+(s.status==='running'?tr("요약을 작성하고 있어요."):tr("요약을 기다리고 있어요."))+'</p>':'')+
    (s?.error?'<p class="summary-error" role="status">'+escape(s.error)+'</p>':'')+
    (action&&b.phase!=='done'&&!s?'<p>'+tr("지금까지의 제출과 검토를 요약해 공책에 남겨요.")+'</p>':'')+
    (action?button('buildSummary',action,'small',b.runId)+' <small>'+escape([label(model,effort),source].join(' · '))+'</small>':'')+'</section>';
}
// Things the seats settled or held without the user. Shown when the run ends so the user decides once.
const followUpKinds={assumption:"AI가 정한 가정",held:"보류된 변경",unresolved:"미합의로 넘어간 것",userCheck:"직접 확인할 것",external:"작업 밖 원인",criterion:"기준 문구 문제",environment:"실행 환경 문제",outsideScope:"재검토 범위 밖 제안"};
const followUpDone=f=>f.confirmed||f.continued;
const manualFollowUp=f=>['criterion','environment','external','userCheck'].includes(f.kind);
// Name first; where it came from (sub-task number, submission) goes beside it in small type.
const followUpTitle=f=>f.title||f.label;
const followUpParts=f=>[Number.isInteger(f.unit)&&tr('세부 작업 {unit}',{unit:f.unit+1}),f.number>0&&tr('제출 v{number}',{number:f.number})].filter(Boolean);
const followUpOrigin=f=>followUpParts(f).join(' · ');
const followUpName=f=>escape(followUpTitle(f))+(followUpOrigin(f)?' <small>'+escape(followUpOrigin(f))+'</small>':'');
// "선택: … · 이유: …" reads better as two labelled lines; other text stays a paragraph.
function followUpDetail(text){
  const m=/^선택:\s*([\s\S]*?)\s*·\s*이유:\s*([\s\S]*)$/.exec(text||'');
  return m?'<dl class="fu-detail"><dt>'+escape(tr("선택"))+'</dt><dd>'+escape(m[1])+'</dd><dt>'+escape(tr("이유"))+'</dt><dd>'+escape(m[2])+'</dd></dl>':
    '<p class="fu-detail">'+escape(text||'')+'</p>';
}
function buildFollowUps(b,r){
  const list=b.followUps||[],open=list.filter(f=>!followUpDone(f));
  if(!list.length)return '';
  const groups=Object.keys(followUpKinds).map(kind=>[kind,list.filter(f=>f.kind===kind)]).filter(([,rows])=>rows.length);
  const canContinue=r.id===last('runs')?.id&&r.resultEntryId&&canStartDesignBuild(currentTask());
  const item=(f,kind)=>{
    const done=followUpDone(f);
    const status=f.confirmed?tr("확정함"):f.continued?tr("후속 실행으로 넘김"):'';
    const history=f.history?.length?'<details><summary>'+escape(tr("이전 확인 기록 {count}건",{count:f.history.length}))+'</summary><ul>'+f.history.map(h=>'<li>'+escape(tr('이전 제출 v{number}',{number:h.number})+' · '+h.detail)+
      (h.proofRecord?button('buildRecord',tr("검증 기록"),'small',(h.sourceRun||f.sourceRun||r.id)+'/'+h.proofRecord):'')+(h.manualCheck?escape(h.manualCheck.text)+fileLinks({id:h.manualCheck.entryId}):h.confirmed?' · '+tr("확정함"):'')+'</li>').join('')+'</ul></details>':'';
    const proof=f.manualCheck?'<div class="fu-proof"><strong>'+escape(tr("직접 확인 기록"))+'</strong> <small>'+escape(stamp(f.manualCheck.verifiedAt))+'</small><p>'+escape(f.manualCheck.text)+'</p>'+fileLinks({id:f.manualCheck.entryId})+'</div>':'';
    const actions=(!f.manualCheck&&!done&&manualFollowUp(f)?button('buildVerifyFollowUp',tr("근거를 남기고 확정"),'small',r.id+'/'+f.id):'')+
      (!done&&kind==='criterion'&&canContinue&&f.currentCriterionExpect?button('buildEditCriterion',tr("기준 고쳐서 이어가기"),'small',r.id+'/'+f.id):'');
    return '<li class="fu-item'+(done?' done':'')+'"><div class="fu-top"><strong>'+escape(followUpTitle(f))+'</strong>'+followUpParts(f).map(x=>'<span class="tag">'+escape(x)+'</span>').join('')+
      (status?'<span class="tag ok">'+icon('check')+escape(status)+'</span>':'')+'</div>'+followUpDetail(f.detail)+history+proof+(actions?'<div class="actions fu-actions">'+actions+'</div>':'')+'</li>';
  };
  return '<section class="build-followups"><div class="build-followups-head"><h4>'+escape(open.length?tr('확인 필요 {count}건',{count:open.length}):tr("확인 필요 항목을 모두 정리했어요"))+'</h4>'+
    (open.length?button('buildFollowUp',tr("항목별로 정하기"),'primary',r.id):'')+'</div>'+
    '<p class="description">'+escape(tr("진행 중에 묻지 않고 AI가 정했거나 보류한 항목이에요. 항목마다 그대로 확정하거나 고쳐서 이어서 구현 합의를 시작할 수 있어요."))+'</p>'+
    groups.map(([kind,rows])=>'<h5>'+escape(tr(followUpKinds[kind]))+'</h5><ul class="fu-list">'+rows.map(f=>item(f,kind)).join('')+'</ul>').join('')+'</section>';
}
function buildAcceptDescription(b){
  return tr('남은 지적이 있는 v{number}를 받아들여요. 사용자 인수로 기록되고, 다음 작업으로 넘어가거나 마지막 작업이면 구현 합의를 마쳐요.',{number:b.number});
}
function buildDriftMessage(b){
  const message=b.driftKind==='submission'&&b.number&&b.message==='제출 파일이 달라졌어요.'?
    tr('v{number}을 제출했을 때와 지금의 프로젝트 파일이 달라요.',{number:b.number}):b.message;
  const paths=b.driftPaths||[];
  return responseBody(message)+(paths.length?'<p>'+escape(tr('달라진 파일'))+'</p><ul class="build-drift-files">'+
    paths.map(name=>'<li><code>'+escape(name)+'</code></li>').join('')+'</ul>':'');
}
function buildCard(r,resultTools=''){
  const b=buildInfo(r.id);if(!b)return '';
  const criterionChanges=(b.criterionEdits||[]).filter(e=>!e.superseded).map(e=>'<p class="build-criterion-change"><strong>'+escape(tr(e.appliedCriteriaVersion?'반영된 기준 문구':'요청한 기준 문구')+' · '+tr('단위 {unit}',{unit:e.unit+1})+' · '+e.criterion)+'</strong><br>'+escape(e.before)+' → '+escape(e.after)+'</p>').join('');
  const controls=[button('buildDetail',tr("판본·검증 이력"),'small',r.id)];
  const fileDrift=b.phase==='drift'&&b.driftKind==='submission';
  const extra=[];
  if(b.stopRequested&&active(r))return `<section class="block"><b>${tr("중단 확인")}</b>`+responseBody(b.message||tr("진행 중인 적용이 끝나면 원본을 대조해요."))+controls[0]+button('cancel',tr("중단 상태 다시 확인"),'small',r.id)+'</section>';
  if(b.phase==='start')controls.push(button('buildContinue',tr("구현 시작"),'small',r.id));
  if(['blocked','drift'].includes(b.phase)||b.phase==='question'&&b.canUserCheck&&!b.questionKind)controls.push(button('buildRetry',
    tr(b.phase==='question'?"직접 확인 기록":fileDrift?"파일이 아직 다른지 확인":b.planPending?"계획 다시 시도":"다시 확인"),'small',r.id));
  const permissionTitle=tr("Claude 검토 명령 실행 권한");
  const permission=b.permissionPending?'<div class="build-permission" role="group" aria-label="'+escape(permissionTitle)+'">'+
    '<div class="decision-from">'+icon('hand')+'<strong>'+escape(permissionTitle)+'</strong></div>'+
    '<div class="decision-choices">'+button('buildAllow',tr("이번 작업에서 허용"),'choice',r.id)+button('buildDeny',tr("허용하지 않기"),'choice',r.id)+'</div>'+
    responseBody(b.message)+'</div>':'';
  if(b.phase==='question'&&b.mergeChoiceId)controls.push(button('buildMerge',tr("제시된 병합 채택"),'small',r.id));
  const permissionDenied=b.questionKind==='reviewPermission'&&!b.permissionPending;
  if(permissionDenied&&b.canAssign)controls.push(button('buildAssign',tr("구현·검토 역할 변경"),'small',r.id));
  if(['blocked','question','drift','start'].includes(b.phase)){
    (permissionDenied?controls:extra).push(button('buildCriteria',tr("기준 변경 요청"),'small',r.id));
  }
  if(b.phase==='drift')controls.push(button('buildInclude',tr(fileDrift?"현재 변경을 작업본에 반영하고 다시 확인":"외부 편집 포함해 이어가기"),'small',r.id));
  if(b.phase==='question'&&!b.questionKind&&!b.questions?.length&&b.unit<b.total)controls.push(button('buildAnswerCriterion',tr("답변과 기준 변경"),'small',r.id));
  if(active(r)&&b.unit+1<b.total)extra.push(button('buildSwap',b.nextRole?tr("다음 단위 교대 취소"):tr("다음 단위 교대 예약"),'small',r.id));
  const who=names[b.phase==='review'?b.reviewer:b.writer];
  const activity=b.phase==='review'?tr('{who}가 v{number} 검토 중',{who,number:b.number}):b.phase==='implement'?tr('{who}가 구현 중',{who}):tr(b.label);
  const version=b.number&&b.phase!=='review'&&b.unit<b.total?(b.planPending?tr('이전 제출 v{number}',{number:b.number}):'v'+b.number):'';
  const unitTitle=b.unit<b.total?b.title:'';
  const headline='<div class="build-head"><b>'+escape(unitTitle||activity)+'</b>'+(unitTitle?'<span class="pill'+(active(r)?' run':'')+'">'+escape(activity)+'</span>':'')+
    (version?'<span class="pill">'+escape(version)+'</span>':'')+(b.open?'<span class="pill attention">'+escape(tr('남은 지적 {count}건',{count:b.open}))+'</span>':'')+
    (b.claudeCommands===true&&b.reviewer==='claude'?'<span class="pill">'+escape(tr("Claude 검토 명령 허용"))+'</span>':'')+
    (b.absorbed?'<span class="pill">'+escape(tr("외부 변경 {count}개 반영",{count:b.absorbed}))+'</span>':'')+'</div>';
  const focus=b.followUpUnits?.length?'<p>'+escape(tr('이어서 확인하는 단위 · {titles}',{titles:b.followUpUnits.join(', ')}))+'</p>':'';
  const units=b.approved.map(u=>{
    const status=u.deferredLabel||(u.reviewer==='held'?tr(u.skipped?'앞 단위 미합의로 보류':'미합의 진행'):'');
    const evidenceLabel=status||(u.reviewer==='user'?tr("사용자 인수"):tr('{who} 승인',{who:names[u.reviewer]}));
    const tone=status?'ev-held':u.reviewer==='user'?'ev-user':'ev-ai';
    const evidence=status&&!u.checks?.length?'<small>'+escape(status)+'</small>':button('buildEvidence',evidenceLabel,'small build-evidence '+tone,r.id+'/'+u.unit);
    const unchecked=(u.checks||[]).filter(c=>!c.provider&&!c.cause).length;
    return '<div class="build-unit"><div><small>'+tr('단위 {unit}',{unit:u.unit+1})+(u.skipped?'':' · v'+u.number)+'</small><strong>'+escape(u.title||tr("승인된 작업"))+'</strong></div><div class="actions">'+
      (u.version?button('buildRecord',tr('{who} 제출',{who:names[u.writer]}),'text-button',r.id+'/'+u.version):'')+evidence+'</div>'+
      (unchecked?'<small>'+tr('미실행 {count}건',{count:unchecked})+'</small>':'')+'</div>';
  }).join('');
  const approvals=units&&'<div class="build-units"><h4>'+tr('작업 단위 {count}개',{count:b.approved.length})+'</h4>'+units+'</div>';
  if(b.phase==='unresolved'){
    const canContinue=!currentTask()?.deferredAt&&r.id===last('runs')?.id;
    const stage=b.planPending?tr("계획 검토에서 멈췄어요"):tr('제출본 v{number} 검토에서 멈췄어요',{number:b.number});
    const status=b.planPending?tr("구현 계획과 확인 기준에 대한 합의가 필요해요."):
      tr('수정이 필요한 지적이 {count}건 남아 있어요.',{count:b.open});
    const choice=(action,label,description)=>'<li>'+button(action,label,'small',r.id)+'<p>'+escape(description)+'</p></li>';
    return '<section class="block build-paused"><b>'+escape(b.title||tr("구현 합의"))+'</b><h3>'+escape(stage)+'</h3><p>'+escape(status)+'</p>'+criterionChanges+
      (b.planPending&&version?'<small>'+escape(version)+'</small>':'')+(b.message?responseBody(b.message):'')+
      '<ul class="build-paused-actions">'+choice('buildDetail',b.open?tr("남은 지적과 검토 기록 보기"):tr("계획과 검토 기록 보기"),
        b.open?tr("어떤 문제가 남았는지와 확인 기준을 먼저 볼 수 있어요."):tr("제안한 작업과 확인 기준, 검토 기록을 볼 수 있어요."))+
      (canContinue?choice('buildExtend',b.planPending?tr("계획 다시 검토"):tr("수정 후 다시 검토"),
        b.planPending?tr("AI가 계획과 확인 기준을 다시 제안하고 검토해요."):tr("AI가 남은 지적을 바탕으로 작업을 이어가고 다시 검토해요.")):'')+
      (canContinue&&b.canAccept?choice('buildAccept',tr('v{number}를 받아들이고 진행',{number:b.number}),buildAcceptDescription(b)):'')+
      '</ul>'+buildScopeChanges(r.id,b)+buildFollowUps(b,r)+approvals+buildSummaryCard(b)+'</section>';
  }
  if(b.phase==='done'){
    const result=b.summary?.result;
    const by=who=>b.approved.filter(u=>who(u.reviewer)).length;
    const aiCount=by(x=>x==='codex'||x==='claude'),userCount=by(x=>x==='user'),heldCount=by(x=>x==='held'),outsideCount=by(x=>x==='external');
    const deferredCount=by(x=>['criterion','environment','deferred'].includes(x));
    const scope=b.approved.map(u=>buildScopeChanges(r.id,u,u.title)).join('');
    return criterionChanges+buildSummaryCard(b)+scope+buildFollowUps(b,r)+`<details class="build-history record-group" data-entry="build-history-${escape(r.id)}"><summary>${tr("합의·검증 이력 보기")}</summary>`+
      (aiCount?'<p>'+tr("검토자가 구현 항목 {count}개를 승인했습니다.",{count:aiCount})+'</p>':'')+
      (userCount?'<p>'+tr("사용자가 구현 항목 {count}개를 인수했습니다.",{count:userCount})+'</p>':'')+
      (heldCount?'<p>'+tr("합의하지 못하고 넘어간 구현 항목이 {count}개 있어요.",{count:heldCount})+'</p>':'')+
      (outsideCount?'<p>'+tr("작업 밖 변경 때문에 넘어간 구현 항목이 {count}개 있어요.",{count:outsideCount})+'</p>':'')+
      (deferredCount?'<p>'+tr("검증을 보류한 구현 항목이 {count}개 있어요.",{count:deferredCount})+'</p>':'')+
      (result?'<small class="build-model">'+escape(tr("완료 보고 작성"))+' · <span>'+escape([b.summary.resultModel,b.summary.resultEffort].filter(Boolean).join(' · '))+'</span></small>':'')+
      (result?.steps?'<p>'+escape(result.overview)+'</p><ol>'+result.steps.map(step=>'<li>'+escape(step)+'</li>').join('')+'</ol>':'')+
      approvals+'<div class="actions">'+controls[0]+'</div></details>'+resultTools;
  }
  // A stopped run leads with its state and one sentence; the per-file comparison lines fold away.
  const stopped=b.phase==='cancelled';
  const lines=stopped&&b.message?b.message.split('\n'):[];
  const stoppedMessage=lines.length?responseBody(lines[0])+(lines.length>1?'<details class="build-compare"><summary>'+tr('원본 대조 내용 ({count}줄)',{count:lines.length-1})+'</summary>'+responseBody(lines.slice(1).join('\n'))+'</details>':''):'';
  const head=stopped?'<div class="build-head"><span class="build-state">'+tr("중단됨")+'</span><b>'+escape(b.unit<b.total?b.title:tr("구현 합의"))+'</b></div>':headline;
  return '<section class="block'+(stopped?' build-stopped':'')+'">'+head+stoppedMessage+criterionChanges+focus+permission+buildScopeChanges(r.id,b)+approvals+buildSummaryCard(b)+
    (fileDrift?buildDriftMessage(b):!stopped&&!permission&&b.message?responseBody(b.message):'')+(b.cancelledFollowUps?buildFollowUps(b,r):'')+'<div class="actions">'+controls.join('')+'</div>'+(extra.length?`<details><summary>${tr("작업 설정")}</summary>`+extra.join('')+'</details>':'')+'</section>';
}
const buildKinds={baseline:'시작 기준본',version:'제출 판본',input:'검증 입력',intent:'적용 전 기록',applied:'원본 반영',external:'외부 편집',rebased:'외부 편집 반영',receipt:'단계 응답',reviewRepair:'검토 근거 보완 요청',verification:'직접 확인',user:'사용자 선택',session:'좌석 세션',interrupted:'중단된 시도',userCheck:'사용자 확인',issueTransition:'지적의 기준 변경',reconciled:'부분 적용 대조',cancelComparison:'중단 시 원본 대조',process:'프로세스',response:'단계 답변',followUps:'확인 필요 항목 기록'};
function verificationLabel(record){
  if(record.rule)return tr("기준 문구의 근거");
  if(record.environmentError)return tr("실행 환경 문제");
  return record.pass?tr("통과"):tr("실패");
}
// Technical logs go last; what the user decided or changed leads.
const archiveGroups=[
  ['판본과 파일 변경',['version','input','baseline','intent','applied','external','rebased','reconciled','cancelComparison']],
  ['검증과 직접 확인',['verification','userCheck','reviewRepair']],
  ['제출·검토·사용자 결정',['receipt','response','user','issueTransition']],
  ['실행 기록',null]];
const splitPath=path=>{const cut=path.lastIndexOf('/');return {dir:path.slice(0,cut+1),name:path.slice(cut+1)};};
const recordRow=(action,id,label,meta,note='',noteTone='',attrs='')=>'<button type="button" class="record-row" data-action="'+action+'" data-id="'+escape(id)+'"'+attrs+'><span class="rr-main"><span class="rr-label">'+escape(label)+'</span>'+
  (meta?'<span class="rr-meta">'+escape(meta)+'</span>':'')+'</span>'+(note?'<span class="rr-note '+noteTone+'">'+escape(note)+'</span>':'')+icon('right')+'</button>';
const dispositionLabels=()=>({late:tr("이전 응답 · 미적용"),invalid:tr("증거 확인 필요"),superseded:tr("추가 지시로 재검토"),drift:tr("원본 변경 · 미적용"),conflict:tr("상충 응답 · 미적용"),accepted:tr("접수")});
function buildArchive(records,runId){
  const groups=archiveGroups.map(([heading,kinds])=>[heading,records.filter(e=>kinds?kinds.includes(e.kind):!archiveGroups.some(([,known])=>known?.includes(e.kind)))]).filter(([,rows])=>rows.length);
  return groups.map(([heading,rows])=>'<details class="record-group"><summary><span class="rg-title">'+escape(tr(heading))+'</span><span class="rg-count">'+tr('{count}건',{count:rows.length})+'</span></summary><div class="rr-list">'+rows.map(e=>{
    const label=e.kind==='verification'?[{writer:tr("구현자"),reviewer:tr("검토자")}[e.role],{command:tr("등록 명령"),explore:tr("탐색 실행"),inspect:tr("파일 읽기")}[e.stage],verificationLabel(e)].filter(Boolean).join(' · '):
      tr(buildKinds[e.kind])||e.kind;
    const disposition=dispositionLabels()[e.disposition];
    return recordRow('buildRecord',runId+'/'+e.id,label,[time(e.createdAt),names[e.provider],e.number&&'v'+e.number].filter(Boolean).join(' · '),disposition,e.disposition==='accepted'?'':'warn');
  }).join('')+'</div></details>').join('');
}
// Plain facts read as a list; anything nested stays available as raw JSON.
const factLabels={disposition:'처리 결과',folderId:'폴더 ID',head:'기준 커밋',prefix:'하위 경로',ignored:'제외한 경로',attempt:'시도',provider:'담당',pid:'프로세스 번호',startedAt:'시작 시각'};
function recordFacts(details){
  const rest={},rows=[];
  for(const [key,value] of Object.entries(details)){
    const code=text=>'<code>'+escape(text)+'</code>';
    const scalar=value===null||['string','number','boolean'].includes(typeof value);
    const list=Array.isArray(value)&&value.every(x=>typeof x==='string');
    if(!scalar&&!list){rest[key]=value;continue;}
    const text=String(value??'');
    const html=list?(value.length?'<ul class="rv-tags">'+value.map(x=>'<li>'+code(x)+'</li>').join('')+'</ul>':'<span class="rv-none">—</span>'):
      text===''?'<span class="rv-none">—</span>':names[text]&&key==='provider'?escape(names[text]):key==='disposition'&&dispositionLabels()[text]?escape(dispositionLabels()[text]):
      /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(text)?escape(stamp(text)):typeof value==='string'&&text.length>=12&&!/\s/.test(text)?code(text):escape(text);
    rows.push('<dt>'+escape(factLabels[key]?tr(factLabels[key]):key)+'</dt><dd>'+html+'</dd>');
  }
  return (rows.length?'<dl class="rv-facts">'+rows.join('')+'</dl>':'')+(Object.keys(rest).length?'<details class="record-group"><summary><span class="rg-title">'+tr("자세한 기록")+'</span></summary><pre>'+escape(JSON.stringify(rest,null,2))+'</pre></details>':'');
}
// Long file lists get a filter; a deleted file has no stored copy to open.
function recordFiles(id,paths,files,deleted=false){
  const rows=paths.map(path=>{
    const {dir,name}=splitPath(path),stored=files?.[path]?.stored;
    return '<li data-name="'+escape(path.toLowerCase())+'">'+(stored?recordRow('buildFile',id,name,dir,'','',' data-path="'+escape(path)+'" title="'+escape(path)+'"'):
      '<div class="record-row"><span class="rr-main"><span class="rr-label">'+escape(name)+'</span>'+(dir?'<span class="rr-meta">'+escape(dir)+'</span>':'')+'</span>'+(deleted?'<span class="rr-note warn">'+tr("삭제")+'</span>':'')+'</div>')+'</li>';
  }).join('');
  const label=tr("파일 이름으로 찾기");
  return (paths.length>8?'<input type="search" class="rv-filter" data-record-filter placeholder="'+escape(label)+'" aria-label="'+escape(label)+'" autocomplete="off">':'')+
    '<ul class="rr-list rv-files">'+rows+'</ul><p class="rv-empty" hidden>'+tr("일치하는 파일이 없어요.")+'</p>';
}
const notice=text=>text?'<div class="rv-notice">'+icon('alert')+responseBody(text)+'</div>':'';
async function buildData(runId,id,extra={}){
  const query=new URLSearchParams({runId,deskId,...(id?{id}:{}),...extra});
  const res=await fetch('/api/buildDetail?'+query),data=await res.json();
  if(!res.ok)throw new Error(data.error);return data;
}
async function buildCommand(action,id){
  if(action==='buildStart')return openBuildStart(id);
  const [runId,recordId]=id.split('/');
  const b=buildInfo(runId);if(!b)return;
  const common={runId,deskId,stamp:b.stamp};
  if(action==='buildSummary'){
    await post('generateBuildSummary',{runId,deskId});await refresh(true);return;
  }
  if(action==='buildEditCriterion'){
    const task=currentTask(),run=all('runs',deskId).find(x=>x.id===runId),item=b.followUps.find(f=>f.id===recordId);
    if(!task||!run?.resultEntryId||runId!==last('runs')?.id||!canStartDesignBuild(task)||item?.kind!=='criterion'||followUpDone(item))return;
    const requestId=crypto.randomUUID();
    return modal(tr("기준 고쳐서 이어가기"),'<strong>'+followUpName(item)+'</strong><p>'+escape(item.detail)+'</p>'+
      field(tr("새 기준 문구"),area('expect',item.currentCriterionExpect,'required maxlength=20000')),tr("고쳐서 이어가기"),form=>{
      const expect=form.get('expect').trim();
      return post('startBuild',{deskId:task.id,provider:task.owner,expectedOwner:task.owner,revision:task.revision,refId:run.resultEntryId,
        scope:'implement',fromDesign:false,requestId,followUpIds:[item.id],criterionEdit:{itemId:item.id,expect},prompt:tr("기준 고쳐서 이어가기")+' · '+item.criterion+' · '+expect});
    });
  }
  if(action==='buildVerifyFollowUp'){
    const item=b.followUps.find(x=>x.id===recordId),requestId=crypto.randomUUID();
    if(!item||followUpDone(item)||!manualFollowUp(item))return;
    return modal(tr("근거를 남기고 확정"),'<strong>'+followUpName(item)+'</strong><p>'+escape(item.detail)+'</p>'+
      field(tr("직접 확인한 내용"),area('observation','','maxlength=20000'))+
      field(tr("근거 파일"),'<input type="file" name="evidence" multiple>'),tr("확정"),async form=>{
      const text=form.get('observation').trim(),files=form.getAll('evidence').filter(f=>f.name);
      if(!text&&!files.length)throw new Error(tr("직접 확인한 내용이나 근거 파일을 추가해 주세요."));
      if(files.length>8||files.reduce((sum,f)=>sum+f.size,0)>16*1024*1024)throw new Error(tr("한 지시에 8개, 총 16 MiB까지 첨부할 수 있어요."));
      const ids=[];
      try{
        for(const file of files)ids.push((await uploadFile(common.deskId,file)).id);
        await post('buildAction',{...common,action:'verifyFollowUp',followUpId:item.id,requestId,text,files:ids});
      }catch(error){
        await Promise.allSettled(ids.map(id=>post('removeUpload',{deskId:common.deskId,id})));
        throw error;
      }
    });
  }
  if(action==='buildFollowUp'){
    const task=currentTask(),run=all('runs',deskId).find(x=>x.id===runId);
    const open=(b.followUps||[]).filter(f=>!followUpDone(f));
    if(!task||!open.length)return;
    // Confirming only records the user's decision; continuing needs the latest run and a free desk.
    const canFix=Boolean(run?.resultEntryId)&&runId===last('runs')?.id&&!task.deferredAt&&canStartDesignBuild(task);
    const choice=(i,value,label,extra='')=>'<label class="fu-choice"><input type="radio" name="f'+i+'" value="'+value+'"'+extra+'> <span>'+escape(label)+'</span></label>';
    const rows=open.map((f,i)=>'<fieldset class="build-followup"><legend>'+followUpName(f)+'</legend>'+followUpDetail(f.detail)+'<div class="fu-choices">'+
      choice(i,'',tr("나중에"),' checked')+choice(i,'confirm',tr("이대로 확정"))+choice(i,'fix',tr("고쳐서 이어가기"),canFix?'':' disabled')+'</div></fieldset>').join('');
    modal(tr("항목별로 정하기"),'<div class="fu-form">'+rows+(canFix?field(tr("고치거나 다시 구현할 내용 (선택)"),area('instruction','','maxlength=20000')):
      '<p class="form-hint">'+escape(tr("가장 최근 실행이고 책상이 비어 있을 때만 고쳐서 이어갈 수 있어요."))+'</p>')+'</div>',tr("정리하기"),async f=>{
      const picked=value=>open.filter((_,i)=>f.get('f'+i)===value);
      const confirm=picked('confirm'),fix=picked('fix');
      if(!confirm.length&&!fix.length)throw new Error(tr("확정하거나 고쳐서 이어갈 항목을 하나 이상 골라 주세요."));
      if(confirm.length)await post('buildAction',{...common,action:'confirmFollowUps',text:JSON.stringify(confirm.map(x=>x.id))});
      if(fix.length)await post('startBuild',{deskId:task.id,provider:task.owner,expectedOwner:task.owner,revision:task.revision,refId:run.resultEntryId,
        fromDesign:false,scope:'implement',followUpIds:fix.map(x=>x.id),requestId:'follow-up:'+runId+':'+task.revision,
        prompt:[tr("이전 구현 합의에서 남은 항목을 확인하고 이어서 구현해 주세요."),
          fix.map((x,i)=>(i+1)+'. '+[followUpOrigin(x),followUpTitle(x)].filter(Boolean).join(' · ')+' · '+x.detail+(x.proposal?'\n'+tr("AI가 제안했다가 적용하지 않은 변경:")+'\n'+x.proposal:'')).join('\n'),f.get('instruction')].filter(Boolean).join('\n\n')});
      await refresh(true);
    });
    $('#dialogContent input[type="radio"]')?.focus();
    return;
  }
  if(action==='buildEvidence'){
    const unit=await buildData(runId,null,{evidenceUnit:recordId});
    // One verdict per check: icon + word, never colour alone. Failures and checks that need a look start open.
    const verdict=c=>c.cause?['attention',tr(followUpKinds[c.cause])]:!c.provider?['wait',tr("미실행")]:c.pass===false?['fail',tr("실패")]:
      c.method==='userCheck'&&c.pass!==true?['wait',tr("이전 기록 · 결과 미선택")]:['done',tr("통과")];
    const checks=(unit.checks||[]).map(c=>({c,v:verdict(c)}));
    const count=kind=>checks.filter(x=>x.v[0]===kind).length;
    const summary=[['done',"통과 {count}"],['fail',"실패 {count}"],['attention',"확인 필요 {count}"],['wait',"결과 없음 {count}"]].filter(([kind])=>count(kind)).map(([kind,label])=>badge(tr(label,{count:count(kind)}),kind)).join('');
    return modal(tr('v{number} 검토 근거',{number:unit.number}),
      '<div class="ev-summary"><strong>'+tr('기준 {count}개',{count:checks.length})+'</strong>'+summary+'</div>'+
      '<p class="ev-sub">'+(unit.comparedAt?escape(tr('원본 대조')+' '+time(unit.comparedAt)):'')+button('buildRecord',tr("검증 입력 보기"),'text-button',runId+'/'+unit.input)+'</p>'+
      checks.map(({c,v:[kind,text]})=>'<details class="record-group ev-card"'+(kind==='fail'||kind==='attention'?' open':'')+'><summary><span class="rv-cid">'+escape(c.id)+'</span><span class="visually-hidden"> · </span>'+
        badge(text,kind)+'<span class="visually-hidden"> · </span><span class="ev-expect">'+escape(c.expect)+'</span></summary>'+
        '<div class="ev-body"><h4 class="ev-label">'+tr("관찰 내용")+'</h4>'+responseBody(c.observation||tr("기록된 관찰 내용이 없어요."))+
        (c.recordId?'<button type="button" class="text-button ev-link" data-action="buildRecord" data-id="'+escape(runId+'/'+c.recordId)+'" aria-label="'+escape(tr('{id} 확인 기록',{id:c.id}))+'">'+tr("확인 기록 열기")+icon('right')+'</button>':'')+'</div></details>').join(''));
  }
  if(action==='buildCompare'){
    const mode=id.split('/')[2],d=await buildData(runId,recordId,{compare:mode});
    return modal(tr("판본 비교"),(mode==='current'?'<p>'+escape(d.paths.every(f=>!f.changed)?tr("현재 파일과 일치"):tr("현재 파일 변경됨"))+' · '+time(d.comparedAt)+'</p>':'')+
      '<div class="rr-list">'+d.paths.map(f=>{const {dir,name}=splitPath(f.path);
        return recordRow('buildDiffFile',id,name,dir,f.changed?tr("변경"):tr("일치"),f.changed?'warn':'ok',' data-path="'+escape(f.path)+'" title="'+escape(f.path)+'"');}).join('')+'</div>');
  }
  if(action==='buildDetail'){
    const d=await buildData(runId);
    const issues=d.issues.length?`<h3 class="rv-title">${tr("열린 지적")}</h3>`+d.issues.map(f=>'<div class="rv-issue">'+responseBody(f.id+' · '+f.actual+'\n'+f.repro+' → '+f.expected)+'</div>').join(''):'';
    const methods={inspect:tr("파일 확인"),command:tr("명령 실행"),userCheck:tr("사용자 확인")};
    return modal(tr("구현 판본과 검증"),(b.phase==='unresolved'?issues:'')+`<h3 class="rv-title">${tr("단위별 확인 기준")}</h3>`+d.units.map((u,i)=>'<details class="record-group"><summary><span class="rg-title">'+escape((i+1)+'. '+u.title)+'</span><span class="rg-count">'+tr('기준 {count}개',{count:u.criteria.length})+'</span></summary><p class="rv-scope">'+
      escape(u.editPaths?.length&&!u.editPaths.includes('*')?tr('합의한 편집 경로 · {paths}',{paths:u.editPaths.join(', ')}):tr('편집 범위 미지정'))+'</p><ul class="rv-criteria">'+
      u.criteria.map(c=>'<li><span class="rv-cid">'+escape(c.id)+'</span><span class="rv-expect">'+escape(c.expect)+'</span><span class="rv-tags"><span class="tag">'+escape(methods[c.method]||c.method)+'</span><span class="tag'+(c.required?' req':'')+'">'+(c.required?tr("필수"):tr("참고"))+'</span></span></li>').join('')+'</ul></details>').join('')+
      (b.phase==='unresolved'?'':issues)+
      `<h3 class="rv-title">${tr("원본 기록")}</h3>`+buildArchive(d.records,runId));
  }
  if(action==='buildRecord'){
    const e=await buildData(runId,recordId);
    if(e.kind==='userCheck'){
      const check=e.body;
      const result=check.explicitResult!==true?tr("이전 기록 · 결과 미선택"):check.pass?tr("통과"):tr("실패");
      return modal(tr("사용자 직접 확인"),responseBody(check.criterion+' · '+result+'\n\n'+check.observation));
    }
    if(e.kind==='verification'){
      const v=e.body;
      const details=[v.provider&&names[v.provider],v.criterion,verificationLabel(v),v.path&&v.path+' · '+tr('{line}행',{line:v.line}),v.rule,v.argv&&JSON.stringify(v.argv),
        v.exitCode!=null&&tr('종료 코드 {code}',{code:v.exitCode}),v.output||v.environmentError,v.truncated&&tr("로그 앞부분 생략"),v.hash&&tr('파일 해시 {hash}',{hash:v.hash})].filter(Boolean);
      return modal(tr("검증 기록"),'<pre>'+escape(details.join('\n'))+'</pre>');
    }
    if(['reconciled','cancelComparison'].includes(e.kind)){
      const c=e.body,rows=e.kind==='reconciled'?c.comparison:c.files;
      const labels={applied:tr("제안과 일치"),remaining:tr("이전 내용과 일치"),changed:tr("추가 변경 · 확인 필요"),excluded:tr("대조 제외 · 확인 필요")};
      const context=[c.projectFolder&&rows.length&&tr('비교 기준 · 취소한 적용 제안의 전후 내용과 원본 프로젝트의 현재 파일 ({folder})',{folder:c.projectFolder}),
        c.workspace&&tr('작업본 위치 · {folder}',{folder:c.workspace}),c.comparedAt&&tr('대조 시각 · {time}',{time:c.comparedAt})].filter(Boolean);
      const version=c.version?button('buildRecord',tr('현재 단위 제출 판본 · v{number} ({id})',c.version),'small',runId+'/'+c.version.id):
        c.version===null?'<p>'+tr('현재 단위에 발행된 제출 판본이 없어요.')+'</p>':'';
      return modal(tr(buildKinds[e.kind]),context.map(line=>'<p>'+escape(line)+'</p>').join('')+version+
        rows.map(f=>'<p>'+escape(f.path+' · '+labels[f.status]+(c.projectFolder&&f.current===null?tr(' (현재 없는 파일)'):''))+
          (f.intent?' '+button('buildRecord',tr('적용 제안 {id}',{id:f.intent}),'small',runId+'/'+f.intent):'')+'</p>').join(''));
    }
    if(e.kind==='reviewRepair')return modal(tr(buildKinds[e.kind]),responseBody(e.body.problems.map(p=>p.message).join('\n')));
    if(e.kind==='issueTransition'){
      const t=e.body;
      return modal(tr(buildKinds[e.kind]),responseBody([t.issue,tr('이전 기준 v{number}',{number:t.from})+' · '+(t.before?.expect||''),t.after?tr('새 기준 v{number}',{number:t.to})+' · '+t.after.expect:tr("폐기"),t.reason].join('\n')));
    }
    const {files,index,paths:_paths,...details}=e.body;
    const paths=e.body.paths||Object.keys(files||{});
    if(e.kind==='version')return modal('v'+e.body.number+' · '+tr('{who} 제출',{who:names[e.body.author]}),
      `<details class="record-group" open><summary>${tr("제출 보고서")}</summary>`+responseBody(e.body.report)+'</details>'+
      (e.body.editPaths?.length?'<p>'+escape(tr('합의한 편집 경로 · {paths}',{paths:e.body.editPaths.join(', ')}))+'</p>':'')+
      buildScopeChanges(runId,{...e.body,version:recordId})+
      '<details class="record-group"><summary><span class="rg-title">'+tr('변경 파일 · {count}개',{count:paths.length})+'</span></summary>'+recordFiles(id,paths,files,true)+'</details>'+
      '<div class="actions">'+Object.entries({baseline:tr("시작 기준과 비교"),parent:tr("직전 판본과 비교"),external:tr("적용 직전과 비교"),current:tr("현재 파일과 비교")}).map(([key,label])=>button('buildCompare',label,'small',id+'/'+key)).join('')+'</div>');
    return modal(tr(buildKinds[e.kind])||e.kind,recordFacts(details)+(paths.length?'<h3 class="rv-title">'+tr('파일 {count}개',{count:paths.length})+'</h3>'+recordFiles(id,paths,files):''));
  }
  const choice={buildAllow:'allow',buildDeny:'deny',buildContinue:'continue',buildSwap:'swap',buildExtend:'extend',buildAccept:'accept',buildRetry:'retry',buildInclude:'retry',buildMerge:'merge',buildCriteria:'criteria',buildAssign:'assign',buildInstruction:'instruct'}[action];
  if(!choice)return;
  const submit=(text,criterion)=>post('buildAction',{...common,action:choice,text,criterion});
  if(action==='buildMerge'){
    const merge=await buildData(runId,b.mergeChoiceId,{mergePreview:'1'});
    return modal(tr('{name} 외부 편집 병합',{name:merge.name}),responseBody(merge.reason)+'<pre>'+escape(merge.diff)+'</pre>',tr("이 변경 채택"),()=>submit());
  }
  if(action==='buildCriteria'||action==='buildAnswerCriterion'){
    const answering=action==='buildAnswerCriterion',criteria=(await buildData(runId)).units[b.unit]?.criteria||[],requestId=crypto.randomUUID();
    const choices=criteria.map(c=>[c.id,c.id+' · '+c.expect]);
    if(!answering)choices.unshift(['',tr("일반 변경 요청")]);
    return modal(tr(answering?"답변과 기준 변경":"단위 기준 변경"),(answering?responseBody(b.message)+field(tr("답변"),area('answer','','required maxlength=20000')):'')+
      field(tr("변경할 기준"),'<select name="criterion" '+(answering?'required':'')+'>'+options(choices)+'</select>')+
      field(tr("새 기준 문구"),area('expect','','required maxlength=20000')),tr(answering?"답변 보내기":"기록"),f=>answering?
        post('buildAction',{...common,action:'answer',requestId,questionId:b.questionId,text:f.get('answer'),criterion:f.get('criterion'),criterionExpect:f.get('expect')}):
        submit(f.get('expect'),f.get('criterion')||undefined));
  }
  if(action==='buildInstruction')return modal(tr("다음 단계 지시"),field(tr("내용"),area('instruction','','required maxlength=20000')),tr("기록"),f=>submit(f.get('instruction')));
  if(action==='buildRetry'&&b.phase==='blocked'&&b.planPending){
    return modal(tr("계획 다시 시도"),'<p><strong>'+escape(currentTask()?.name||'')+'</strong></p>'+notice(b.message)+
      '<p class="description">'+escape(tr("AI가 위 내용을 확인하고 멈춘 계획 단계부터 다시 진행해요."))+'</p>',
      tr("계획 다시 시도"),()=>submit());
  }
  if(action==='buildRetry'&&b.phase==='drift'&&b.driftKind==='submission'){
    const label=tr("파일이 아직 다른지 확인");
    return modal(label,buildDriftMessage(b)+'<p class="description">'+
      escape(tr("프로젝트 파일을 다시 비교해요. 차이가 해결됐으면 멈췄던 단계부터 이어가요."))+'</p>'+
      field(tr("추가로 전달할 내용 (선택)"),area('answer','','maxlength=20000')),label,f=>submit(f.get('answer')));
  }
  if(action==='buildRetry'){
    const checks=b.canUserCheck&&b.version?(await buildData(runId)).units[b.unit]?.criteria.filter(c=>c.method==='userCheck')||[]:[];
    const requestId=crypto.randomUUID();
    const recordCheck=b.phase==='question'&&checks.length>0;
    const retryChoice=recordCheck?'':'<label class="build-retry-choice"><input type="radio" name="check" value="" checked> '+escape(tr("단계 재시도"))+'</label>';
    const choices=checks.map(c=>'<div class="build-check"><p><strong>'+escape(c.id)+'</strong> · '+escape(c.expect)+'</p>'+
      [['pass',tr("통과")],['fail',tr("실패")]].map(([value,label])=>'<label><input type="radio" name="check" value="'+
        value+'/'+escape(c.id)+'" aria-label="'+escape(c.id+' · '+label)+'"'+(recordCheck?' required':'')+'> '+escape(label)+'</label>').join('')+'</div>').join('');
    modal(recordCheck?tr("직접 확인 기록"):tr("현재 단계 이어가기"),notice(b.message)+
      (checks.length?'<fieldset class="build-checks"><legend>'+escape(tr("직접 확인한 기준과 결과"))+'</legend>'+retryChoice+choices+'</fieldset>':'')+
      field(tr("답변 또는 확인한 내용"),area('answer','','maxlength=20000 '+(b.phase==='question'?'required':''))),tr("이어가기"),f=>
      f.get('check')?post('buildAction',{...common,action:'userCheck',requestId,text:f.get('answer'),criterion:f.get('check').slice(5),pass:f.get('check').startsWith('pass/')}):submit(f.get('answer')));
    $('#dialogContent input[type="radio"]')?.focus();
    return;
  }
  if(action==='buildAccept')return confirmAction(tr('v{number}를 받아들이고 진행',{number:b.number}),buildAcceptDescription(b),tr("사용자 인수"),()=>submit());
  if(action==='buildInclude'&&b.driftKind==='submission'){
    const label=tr("현재 변경을 작업본에 반영하고 다시 확인");
    return modal(label,buildDriftMessage(b)+'<p class="description">'+
      escape(tr("프로젝트 파일의 현재 변경을 AI 작업본에 반영한 뒤 다시 확인해요. 기존 작업본은 이력에 남아요."))+'</p>',label,()=>submit('include'));
  }
  if(action==='buildInclude')return confirmAction(tr("외부 편집 포함"),tr("원본의 현재 편집을 작업본에 반영하고 다시 확인해요. 기존 작업본은 이력에 보존해요."),tr("계속"),()=>submit('include'));
  await submit();await refresh(true);
}

function smallDesk(t,hidden){
  const run=last('runs'),q=openQuestion();
  const staged=isStaged(run?.purpose);
  const steps=staged?currentDesignSteps(run):[];
  const build=run?.purpose==='agreedBuild'&&buildInfo(run.id);
  const bookState=t.done?"done":t.owner&&!t.deferredAt?"open":"closed";
  const cover=`<img src="/sprites/notebook-${bookState}.webp" alt="" draggable="false">`;
  const locked=t.done || !!t.deferredAt || active(run) || run?.status==='uncertain';
  const seatIds=[...characters,...Object.keys(names).filter(id=>!characters.includes(id))];
  const seats=seatIds.map(id=>{
    const name=names[id]||familiarNames[id];
    const owner=t.owner===id;
    const step=staged && active(run) && steps.findLast(s=>s.provider===id);
    const buildTurn=build && (['plan','implement'].includes(build.phase)?build.writer:['checkPlan','review'].includes(build.phase)?build.reviewer:null);
    const working=run?.status==='running' && (isStaged(run.purpose)?step?.status==='running':
      build?buildTurn===id:run.provider===id && run.purpose!=='auto');
    const live=run?.status==='running' && run.contextStates?.find(c=>c.provider===id);
    const context=live || (!working && seatSessionRun(id)?.contextStates?.find(c=>c.provider===id));
    const usage=Number.isFinite(context?.percent)
      ? ` <span${context.percent>=80?' class="ctx-high"':''} title="${escape(tr('컨텍스트 약 {percent}% 사용',{percent:context.percent}))}">(${context.percent}%)</span>`:'';
    const compacting=live?.compacting && !run.stopping?`<small role="status">${tr('이전 대화를 압축하고 있어요…')}</small>`:'';
    const agreement=build && active(run)?{pose:buildTurn===id?(build.phase==='implement'?'implement':build.phase==='review'?'review':'design'):'queued',
      summary:buildTurn===id?tr(build.label):(id===build.writer?tr("구현 담당"):tr("검토 담당"))+' · '+tr('대기')}:
      run?.purpose==='consensus' && !t.done ? consensusSeat(id,run,steps,consensusInfo(run),names):
      run?.purpose==='consensusReview' && !t.done ? reviewSeat(run,step,steps):null;
    const fast=run?.status==='running' && !run.stopping && (isStaged(run.purpose)
      ? step?.status==='running' && step.fast
      : run.provider===id && run.purpose!=='auto' && run.fast);
    const pose=t.deferredAt?'idle':agreement?agreement.pose:step?({queued:'queued',running:step.stage.startsWith('review')?'review':'design',question:'question',failed:'error',completed:'done'})[step.status]||'idle':seatMotion(id,t,run,q);
    const summary=t.deferredAt?tr("쉬는 중"):agreement?agreement.summary:step?designLabel(step)+' · '+tr(stepStatuses[step.status]):pose==='idle'?tr("쉬는 중"):pose==='ready'?tr("지시 대기"):t.done?tr("일감 완료"):run?.stopping?tr("중단 요청 중"):run?.status==='completed'?tr("응답 완료"):status(t.id)[1];
    const book=owner?`<button class="notebook" data-action="handoff" draggable="${!locked}" ${locked?'disabled':''} aria-label="${tr("공책 건네기")}" title="${tr("공책 건네기")}">${cover}</button>`:'';
    const reviewModes=unresolvedReference()?['review','independentReview']:['review','independentReview','implement'];
    const shortcuts=!owner&&t.owner&&reference()&&!locked?`<div class="dropzones">${reviewModes.map(k=>`<button class="drop" data-action="drop" data-id="${escape(id)}" data-purpose="${k}">${tr('{purpose} 맡기기',{purpose:tr(k==='independentReview'?'독립 리뷰':purposes[k])})}</button>`).join('')}</div>`:'';
    const workModel=currentCallModel(run,id);
    const model=!t.deferredAt && workModel?button('settings',workModel,'seat-model',id):'';
    const retry=id==='codex' && !run?.stopping && run?.codexRetry;
    const label=`<div class="seat-info"><b>${escape(name)}${usage}</b>${model}<small data-pose="${escape(pose)}"${retry?' role="status"':''}>${escape(retry || summary)}</small>${compacting}</div>${book}${!owner&&!locked?button('move',tr("공책 놓기"),'place',id):''}${shortcuts}`;
    if(!characters.includes(id)) return `<div class="seat ${escape(id)}" data-seat="${escape(id)}">${label}</div>`;
    // The desk art follows the saved layout; the name, model and controls stay on one shared baseline.
    const marker=fast?`<svg class="fast-chevrons" viewBox="0 0 44 24" role="img" aria-label="${tr("Fast 작업 중")}">
      <defs><linearGradient id="fast-gold-${id}" x2="0" y2="1" gradientUnits="objectBoundingBox"><stop stop-color="#ffdf82"/><stop offset="1" stop-color="#db982e"/></linearGradient></defs>
      <g fill="url(#fast-gold-${id})" stroke="#493d28" stroke-width="1.8" stroke-linejoin="round">
        <path d="M3 3h8l9 9-9 9H3l9-9z"/><path d="M20 3h8l9 9-9 9h-8l9-9z"/>
      </g></svg>`:'';
    return [hidden?'':`<div class="desk-piece" data-seat="${escape(id)}"><div class="seat-figure">${worker(id,pose,t.id)}${marker}</div></div>`,`<div class="seat seat-label ${escape(id)}" data-seat="${escape(id)}">${label}</div>`];
  });
  const cast=seats.slice(0,characters.length);
  return `<div class="tabletop studio ${hidden?'compact':''} ${handoff?'handoff':''}" aria-label="${tr("AI 작업 책상")}"><div class="seat-stage">${cast.map(s=>s[0]).join('')}${cast.map(s=>s[1]).join('')}</div>${seats.slice(characters.length).join('')}${!t.owner&&!t.deferredAt?`<button class="notebook loose" draggable="true" data-action="handoff" aria-label="${tr("첫 수신자 선택")}" title="${tr("공책을 받을 AI 선택")}">${cover}</button>`:""}</div>`;
}
// An unresolved report is not a design to build from, so its implement shortcut is hidden.
function unresolvedReference(){
  const run=state.runs.find(r=>r.id===reference()?.runId);
  return run?.outcome==='unresolved';
}
function heldInstructions(){
  const entries=new Map(all('entries').map(e=>[e.id,e]));
  return state.supplements.filter(m=>m.status==='held' && entries.has(m.entryId)).map(m=>({...m,text:entries.get(m.entryId).text}));
}
async function moveBook(id,from){
  const task=currentTask();
  if(!task || task.deferredAt)return;
  const data={deskId,provider:id,expectedOwner:from?from.owner:task.owner,revision:from?from.revision:task.revision};
  const q=openQuestion();
  async function save(){
    await post('move',data);handoff=false;
    const d=draft(data.deskId);d.owner=id;d.acknowledge=false;
    await refresh(true);$('#message').focus();
  }
  const held=heldInstructions();data.cancelHeld=held.map(m=>m.id);
  if(q || held.length){if(q)data.cancelQuestionId=q.id;return confirmAction(tr("대기 요청 취소 후 이동"),[q?.text,...held.map(m=>m.text)].filter(Boolean).join('\n'),tr("취소 후 이동"),save);}
  await save();
}
const deliveryNames={pending:'예약됨',held:'보류됨',sending:'전달 중',unconfirmed:'전달 미확인',delivered:'현재 실행에 전달됨',attached:'첫 입력에 추가됨',scheduled:'후속 차례로 전달됨',withdrawn:'취소됨'};
function attachmentPreview(file,url){
  const name=escape(file.name);
  return `<button type="button" class="attachment-preview" data-action="viewImage" data-id="${escape(file.key||file.id)}" aria-label="${tr('{name} 확대',{name})}"><img src="${escape(url)}" alt="${name}" loading="lazy"></button>`;
}
function fileLinks(entry){
  return (state.attachments||[]).filter(f=>f.entryId===entry.id).map(f=>{
    const url='/api/attachment?'+new URLSearchParams({id:f.id,deskId:f.deskId});
    const name=escape(f.name);
    if(f.mime?.startsWith('image/')) return attachmentPreview(f,url);
    return `<a class="file-link" download="${name}" href="${url}">${name}</a>`;
  }).join(' ');
}
function runStatus(r){
  if(r.purpose==='agreedBuild'&&r.status!=='uncertain'&&buildInfo(r.id))return tr(buildInfo(r.id).label);
  if(isStaged(r.purpose) && active(r)) return status(r.deskId)[1];
  if(r.outcome) return outcomeNames[r.outcome];
  const answered=r.status==='question' && state.questions.find(q=>q.runId===r.id && q.status!=='open');
  return {queued:tr("차례 대기"),running:r.stopping?tr("중단 요청 중"):tr("진행 중"),question:answered?(answered.status==='answered'?tr("답변됨"):tr("질문 취소")):tr("결정 필요"),completed:tr("응답 완료"),failed:tr("실패"),cancelled:tr("중단됨"),uncertain:tr("종료 확인 필요")}[r.status] || r.status;
}
const stepStatuses={queued:'대기',running:'진행 중',completed:'완료',failed:'재시도 필요',question:'답변 필요',cancelled:'중단'};
function currentDesignSteps(run,snapshot=state){
  const steps=(snapshot.designSteps||[]).filter(s=>s.runId===run.id);
  return steps.filter(s=>s.round===steps.at(-1)?.round);
}
const consensusInfo=run=>(state.consensus||[]).find(c=>c.runId===run.id) || {maxTurns:0,counts:{},lastMove:null};
const reviewTypes={implementation:'구현',design:'설계',idea:'아이디어'};

function reviewProgress(run,steps){
  const latest=steps.at(-1);
  if(!latest)return '';
  const pending=steps.filter(s=>s.turn===latest.turn && s.status!=='completed');
  const waiting=pending.filter(s=>s.status!=='cancelled');
  const completed=Math.max(0,latest.turn-Number(pending.length>0));
  const limit=consensusInfo(run).maxTurns;
  const stage=run.outcome?outcomeNames[run.outcome]:latest.turn?tr('{round}번째 교차 리뷰',{round:latest.turn}):tr('첫 독립 리뷰');
  return [stage,tr('완료 {count}/{limit}왕복',{count:completed,limit}),
    active(run) && waiting.length && tr('응답 대기 · {who}',{who:waiting.map(s=>names[s.provider]||s.provider).join(' · ')})
  ].filter(Boolean).join(' · ');
}

function reviewSeat(run,step,steps){
  if(run.outcome)return {pose:run.outcome==='unresolved'?'stopped':'done',summary:outcomeNames[run.outcome]};
  if(step?.status!=='completed')return null;
  const peer=steps.find(s=>s.turn===step.turn && s.provider!==step.provider && s.status!=='completed');
  return {pose:'queued',summary:designLabel(step)+' · '+(peer?tr('{who} 응답 대기',{who:names[peer.provider]||peer.provider}):tr('다음 차례 대기'))};
}
// Deliberately one row for both seats: who writes what is already in the seat labels.
function consensusMeter(run,t){
  if(run?.purpose!=='consensus' || t.done || !(active(run) || run.outcome)) return '';
  const steps=currentDesignSteps(run),info=consensusInfo(run),step=steps.at(-1);
  const versions=consensusVersions(steps),latest=versions.at(-1);
  const turn=step?.stage==='response'?turnLabel(step,info):steps.some(s=>s.stage==='version')?tr("첫 판본 작성"):tr("독립 원안");
  const head=[run.outcome?outcomeNames[run.outcome]:tr("설계 합의 중"),turn,latest && tr('최신 v{number} ({who})',{number:latest.number,who:names[latest.provider]})].filter(Boolean).join(' · ');
  const dots=versions.map(v=>`<li>${button('designDetail',`v${v.number} ${names[v.provider]}`,'version '+v.provider,v.id)}</li>`).join('');
  const counts=[['agreed',tr("합의")],['conceded',tr("양보")],['userDecided',tr("사용자 결정")],['open',tr("남음")],['needsUser',tr("결정 필요")]]
    .filter(([key])=>info.counts[key]).map(([key,name])=>`${name} ${info.counts[key]}`).join(' · ');
  const move=info.lastMove && tr('최근: {who}의 {issue} {move}',{who:names[info.lastMove.provider],issue:info.lastMove.id,move:info.lastMove.move==='concede'?tr('양보'):tr('입장 변경')});
  const pause=active(run) && issuePause(steps);
  return `<section class="consensus-meter ${run.outcome==='unresolved'?'unresolved':''}" aria-label="${tr("합의 진행")}">
    <b>${escape(head)}</b>${dots?`<ol aria-label="${tr("판본")}">${dots}</ol>`:''}
    ${counts||move?`<p>${escape([counts && tr('쟁점 {counts}',{counts}),move].filter(Boolean).join(' / '))}</p>`:''}
    ${active(run) && isLastTurn(step,info)?`<p>${tr("마지막 턴이에요. 사용자에게 넘길 쟁점 없이 수정하면 미합의로 끝나요.")}</p>`:''}
    ${pause?button('designDetail',t.deferredAt?tr("쟁점 보기"):tr("쟁점 결정하기"),t.deferredAt?'small':'small primary',pause.id):''}</section>`;
}
function announceConsensus(task){
  const run=task && last('runs'),live=$('#consensusLive');
  const text=run?.purpose==='consensus'?consensusNotice(run,currentDesignSteps(run),consensusInfo(run),names):
    run?.purpose==='consensusReview'?reviewProgress(run,currentDesignSteps(run)):'';
  if(live.textContent!==text) live.textContent=text;
}
async function showLedger(runId){
  const res=await fetch('/api/ledger?'+new URLSearchParams({runId})),data=await res.json();
  if(!res.ok) throw new Error(data.error);
  const states={open:tr("남음"),agreed:tr("합의"),conceded:tr("양보"),needsUser:tr("결정 필요"),userDecided:tr("사용자 결정")};
  const moves={keep:tr("유지"),change:tr("입장 제시·변경"),agree:tr("이견 없음"),concede:tr("양보"),needsUser:tr("사용자에게 넘김")};
  const rows=data.issues.map(i=>`<section class="ledger-issue"><h3>${escape(i.id.startsWith('Q:')?i.topic:i.id+' '+i.topic)} ${badge(states[i.state],i.state==='needsUser'?'attention':['agreed','conceded','userDecided'].includes(i.state)?'done':'wait')}</h3>
    ${i.acceptedPosition && ['agreed','conceded'].includes(i.state)?`<p><b>${tr("채택한 입장")}</b> ${escape(i.acceptedPosition)}</p>`:''}
    ${Object.entries(i.stance).map(([p,s])=>`<p><b>${escape(names[p]||p)} · ${moves[s.move]}</b> ${escape(s.position)}${s.reason?`<br><small>${escape(s.reason)}</small>`:''}</p>`).join('')}
    ${i.decision?`<p><b>${tr("사용자 결정")}</b> ${escape(i.decision)}</p>`:''}${i.evidence.length?`<p><small>${tr("근거:")} ${escape(i.evidence.join(' · '))}</small></p>`:''}</section>`).join('');
  modal(tr("쟁점 원장"),rows||`<p class="empty">${tr("아직 등록된 쟁점이 없어요.")}</p>`);
}
function designLabel(s){
  const author=names[s.provider] || s.provider;
  if(s.stage==='reviewOpening') return tr('{author} 첫 독립 리뷰',{author});
  if(s.stage==='reviewExchange') return tr('{author} · {round}번째 교차 리뷰',{author,round:s.turn});
  if(state.runs.find(r=>r.id===s.runId)?.purpose==='consensus') return consensusLabel(s,names);
  if(s.stage==='review') return tr('{author} → {other} 원안 리뷰',{author:names[s.provider],other:names[s.provider==='codex'?'claude':'codex']});
  return tr(s.stage==='draft'?'{author} 원안':'{author} 최종 정리',{author:names[s.provider]});
}
function designPanel(run){
  const steps=(state.designSteps||[]).filter(s=>s.runId===run.id);
  return '<div class="design-steps">'+steps.map(s=>button('designDetail',(steps.at(-1).round>1?tr('{round}회차',{round:s.round})+' · ':'')+designLabel(s)+' · '+tr(stepStatuses[s.status]),'small',s.id)).join('')+(run.purpose==='consensus'?button('ledger',tr("쟁점 원장"),'small',run.id):'')+'</div>'+agreedBy(run,steps);
}
function reviewNotebook(run){
  const progress=reviewProgress(run,currentDesignSteps(run));
  return `<section class="consensus-meter" aria-label="${escape(tr('합의 리뷰 진행'))}">
    ${progress?`<b>${escape(progress)}</b>`:''}
    ${button('reviewRecord',tr(run.outcome?'검토 대상과 쟁점별 리뷰 원문':'검토 대상 보기'),'small',run.id)}
  </section>`;
}

async function showReviewRecord(runId){
  const sourceDesk=deskId;
  const res=await fetch('/api/consensusReview?'+new URLSearchParams({runId}));
  const review=await res.json();
  if(!res.ok)throw new Error(review.error);
  if(deskId!==sourceDesk)return;
  const run=state.runs.find(r=>r.id===runId);
  if(!run)return;
  const steps=currentDesignSteps(run).filter(s=>s.status==='completed');
  const link=step=>button('designDetail',designLabel(step),'small',step.id);
  const openings=steps.filter(s=>s.turn===0).map(link).join('');
  const materialName=({name})=>name.startsWith('@attachment:')?name.replace(/^@attachment:[^ ]+ \((.*)\)$/s,'$1'):
    name.startsWith('@notebook:')?reviewEntryLabel(all('entries').find(e=>e.id===name.slice(10)))||name:name;
  const evidence=issue=>{
    const sources=new Set(issue.origins.map(o=>o.provider+':'+o.turn));
    for(const provider of characters){
      if(issue.positions[provider]?.length)sources.add(provider+':'+review.completedRounds);
      for(const position of [...(issue.positions[provider]??[]),...issue.origins.filter(o=>o.provider===provider)]){
        for(const item of position.evidence){
          if(item.source.startsWith('@review:')) sources.add(item.source.slice(8));
        }
      }
    }
    return `<div class="review-evidence"><b>${escape(issue.id+' '+issue.topic)}</b><div class="review-source-buttons">
      ${steps.filter(s=>sources.has(s.provider+':'+s.turn)).map(link).join('')}</div></div>`;
  };
  const section=(title,open)=>{
    const rows=review.issues.filter(i=>(i.state==='open')===open).map(evidence).join('');
    return rows?`<h3>${escape(tr(title))}</h3>${rows}`:'';
  };
  modal(tr('검토 대상과 쟁점별 리뷰 원문'),`<p><b>${escape(tr(reviewTypes[review.type]))}</b> · ${escape(review.revision)}</p>
    <p class="entry-text">${escape(review.request)}</p>
    ${review.materials.length?`<h3>${escape(tr('고정 자료'))}</h3><ul>${review.materials.map(item=>`<li>${escape(materialName(item))}</li>`).join('')}</ul>`:''}
    ${review.outcome?section('합의하거나 철회한 쟁점',false)+section('남은 쟁점',true):''}
    ${openings?`<div class="review-source-buttons">${openings}</div>`:''}`);
}

function agreedBy(run,steps){
  const end=run.purpose==='consensus' && steps.at(-1);
  if(end?.verdict!=='agree') return '';
  const author=names[steps.find(s=>s.id===end.targetId)?.provider];
  return `<p class="cap">${escape(tr('v{number} 작성 {author} · 동의 {reviewer}',{number:end.turn,author,reviewer:names[end.provider]}))}</p>`;
}
async function showDesignStep(id,part){
  async function detail(id){
    const res=await fetch('/api/designStep?'+new URLSearchParams({id}));
    const step=await res.json();if(!res.ok)throw new Error(step.error);
    return step;
  }
  const s=await detail(id);
  const stepBody=text=>responseBody(text,deskId,mentionsByRun.get(s.runId));
  const mark=(key,html)=>part?`<div data-step-section="${key}">${html}</div>`:html;
  function listedQuestion(text,questions){
    if(!questions?.length)return stepBody(text);
    const titles=questions.map((q,i)=>(i+1)+'. '+q.question).join('\n');
    return (text && text!==titles?stepBody(text):'')+decisionQuestionsList(questions);
  }
  const answers=s.answers.map((a,i)=>{
    const refs=referencesByEntry.get(a.referenceInputId);
    const answer=refs?promptBody(a.text,mentionsByRun.get(s.runId),project(),deskId,refs):stepBody(a.text);
    return mark('question:'+i,listedQuestion(a.question,a.questions))+mark('answer:'+i,answer);
  }).join('');
  const body='<div class="design-step-content">'+mark('text',stepBody(s.text || tr(stepStatuses[s.status])))+answers+'</div>';
  const title=designLabel(s)+' · '+tr(stepStatuses[s.status]);
  function present(heading,contents,label,submit){
    if(!part) return modal(heading,contents,label,submit);
    // The user may have returned to the search list while the detail was loading.
    if(history.state?.entryId!==id || history.state.stepPart!==part) return;
    modal(heading,'<div data-stage-search>'+contents+'</div>'+recordReturnButton());
    const normalize=text=>text.normalize('NFC').toLowerCase().replace(/\s+/gu,' ').trim();
    const query=normalize(history.state.query||'');
    const matches=el=>el && normalize(el.innerText).includes(query);
    let target=$(`#dialogContent [data-step-section="${CSS.escape(part)}"]`);
    // An open question can move into the answer history between search and click.
    if(part==='currentQuestion' && !matches(target)){
      target=[...document.querySelectorAll('#dialogContent [data-step-section^="question:"]')].findLast(matches);
    }
    if(matches(target)){
      target.tabIndex=-1;target.classList.add('record-target');
      target.focus({preventScroll:true});target.scrollIntoView({block:'center'});
    }else toast(tr('검색한 뒤 단계 내용이 바뀌었어요.'));
  }
  const readOnly=!!part || !!currentTask()?.deferredAt;
  if(s.status==='failed' && !part) return readOnly?modal(title,body):modal(title,body,tr("이 단계 다시 시도"),()=>post('resumeDesign',{id,attempt:s.attempt}));
  if(s.question?.issues && (s.status==='question' || part)) return present(tr("쟁점 결정"),
    (part?body:'')+mark('currentQuestion',stepBody(s.question.text)+s.question.issues.map(i=>`<fieldset><legend>${escape(i.id)} ${escape(i.topic)}</legend>
      ${i.stances.map(x=>`<p><b>${escape(names[x.provider]||x.provider)}</b> ${escape(x.position)}${x.reason?`<br><small>${escape(x.reason)}</small>`:''}</p>${readOnly?'':button('designChoice',tr('{who} 입장으로',{who:names[x.provider]||x.provider}),'small',x.position)}`).join('')}
      ${readOnly?'':field(tr("결정"),area('issue-'+i.id,'','maxlength=20000'))}</fieldset>`).join(''))+
      (readOnly?'':field(tr("적용 범위"),`<select name="scope"><option value="step">${tr("이 쟁점에 답변하고 이어가기")}</option><option value="common">${tr("공통 조건을 바꿔 원안부터 다시 시작")}</option></select>`)),
    readOnly?null:tr("결정 보내기"),readOnly?null:f=>post('resumeDesign',{id,attempt:s.attempt,scope:f.get('scope'),
      answers:Object.fromEntries(s.question.issues.map(i=>[i.id,f.get('issue-'+i.id).trim()]).filter(([,text])=>text))}));
  if(s.question && (s.status==='question' || part)){
    const other=!part && state.designSteps.find(x=>x.runId===s.runId && x.round===s.round && x.stage===s.stage && x.id!==id && x.status==='question');
    const peer=other && await detail(other.id);
    const groups={},drafts={};
    function answerField(step,name){
      const items=questionItems(step.question);
      if(items.length){
        groups[name]={step,items};
        const label=escape(designLabel(step));
        const toggle=name==='peer'?field(tr('함께 보낼 답변 (선택)'),'<input type="checkbox" name="includePeer">'):'';
        const content=readOnly?listedQuestion(step.question.questions?.length?step.question.text:'',items)+(step.question.options||[]).map(o=>`<p>${escape(o)}</p>`).join(''):
          toggle+'<fieldset class="decision-group" data-stage-questions="'+name+'" aria-label="'+label+'"></fieldset>';
        return '<fieldset><legend>'+label+'</legend>'+content+'</fieldset>';
      }
      return '<fieldset><legend>'+escape(designLabel(step))+'</legend>'+stepBody(step.question.text)+
        (step.question.options||[]).map(o=>readOnly?`<p>${escape(o)}</p>`:button('designChoice',o,'small',o)).join('')+
        (readOnly?'':field(name==='text'?tr("답변"):tr("함께 보낼 답변 (선택)"),area(name,'',(name==='text'?'required ':'')+'maxlength=100000')))+'</fieldset>';
    }
    let sending=false,includePeer;
    function update(){
      const peerHost=$('[data-stage-questions="peer"]');
      if(peerHost){peerHost.hidden=!includePeer.checked;peerHost.disabled=peerHost.hidden || sending;}
      $('#confirm').disabled=sending || (drafts.text && !drafts.text.value) || (includePeer?.checked && !drafts.peer.value);
    }
    async function submit(f){
      const answer=drafts.text?drafts.text.value:f.get('text');
      const otherAnswer=drafts.peer?(includePeer.checked?drafts.peer.value:''):f.get('peer');
      if(sending || !answer?.trim() || (includePeer?.checked && !otherAnswer))throw new Error(tr('답변 필요'));
      sending=true;
      const inputs=$('#dialogContent').querySelectorAll('fieldset,input,select,textarea');
      const enabled=[...inputs].filter(el=>!el.disabled);
      for(const el of enabled)el.disabled=true;
      try{
        await post('resumeDesign',{id,attempt:s.attempt,text:answer,scope:f.get('scope') ?? 'step',
          peerAnswer:otherAnswer?.trim()?{id:peer.id,attempt:peer.attempt,text:otherAnswer}:undefined});
        drafts.text?.clear();
        if(otherAnswer)drafts.peer?.clear();
      }finally{
        sending=false;
        for(const el of enabled)el.disabled=false;
      }
    }
    present(title,body+mark('currentQuestion',answerField(s,'text'))+(peer?.status==='question' && !peer.question?.issues?answerField(peer,'peer'):'')+
      (readOnly || s.stage.startsWith('review') && s.stage!=='review'?'':field(tr("적용 범위"),`<select name="scope"><option value="step">${tr("이 단계에 답변")}</option><option value="common">${tr("공통 조건을 바꿔 다시 시작")}</option></select>`)),
      readOnly?null:tr("답변 보내기"),readOnly?null:submit);
    if(!readOnly){
      includePeer=$('#dialogContent [name="includePeer"]');
      for(const [name,{step,items}] of Object.entries(groups)){
        const host=$('[data-stage-questions="'+name+'"]');
        drafts[name]=mountDecisionSteps(host,items,step.id+'.'+step.attempt,update,step.question.options);
      }
      if(includePeer){includePeer.checked=drafts.peer.started;includePeer.onchange=update;}
      update();
    }
    return;
  }
  present(title,body);
}
function runList(runs){
  if(!runs.length) return '';
  // Days group the rows so each row only needs its time; a finished run is just a check.
  const day=value=>{
    const date=new Date(value),now=new Date(),back=Math.round((new Date(now.getFullYear(),now.getMonth(),now.getDate())-new Date(date.getFullYear(),date.getMonth(),date.getDate()))/864e5);
    return back===0?tr("오늘"):back===1?tr("어제"):historyDate(date);
  };
  let current='';
  const rows=runs.map(r=>{
    const heading=day(r.createdAt),head=heading===current?'':`<li class="flow-day">${escape(heading)}</li>`;current=heading;
    const text=runStatus(r),kind=r.outcome==='unresolved'?'attention':runTone(r);
    const state=r.status==='completed'&&!r.outcome?`<span class="run-ok">${icon('check')}<span class="visually-hidden">${escape(text)}</span></span>`:
      `<small${kind?` class="pill ${escape(kind)}"`:''}>${kind&&kind!=='run'?icon(pillIcons[kind]):''}${escape(text)}</small>`;
    return head+`<li><button type="button" data-action="flow" data-id="${escape(r.id)}">
    <time datetime="${escape(r.createdAt)}" title="${escape(stamp(r.createdAt))}">${time(r.createdAt)}</time>
    <b><span class="who ${escape(r.provider)}">${escape(names[r.provider] || r.provider)}</span> · ${escape(runPurpose(r))}</b>${state}</button></li>`;
  });
  return `<nav class="flow" aria-labelledby="flowTitle"><h2 id="flowTitle">${tr("작업 이력")} <span class="rg-count">${runs.length}</span></h2><ol>${rows.join('')}</ol></nav>`;
}
const progressLogs=new Map();
const interrupted=run=>['failed','cancelled','uncertain'].includes(run.status);
function syncProgress(){
  const runs=currentTask()?all('runs'):[];
  for(const [id,log] of progressLogs){
    const run=runs.find(r=>r.id===id);
    if(!run || run.status!==log.status) progressLogs.delete(id);
  }
  for(const run of runs){
    if(!run.progressSeq || !(active(run) || (interrupted(run) && document.getElementById('progress-'+run.id)?.open))) continue;
    let log=progressLogs.get(run.id);
    if(!log){
      log={status:run.status,entries:[],after:0,loading:false};
      progressLogs.set(run.id,log);
    }
    if(!log.loading && log.after<run.progressSeq) void loadProgress(run,log);
  }
}
async function loadProgress(run,log){
  log.loading=true;
  try{
    while(log.after<run.progressSeq){
      const res=await fetch('/api/progress?'+new URLSearchParams({runId:run.id,after:log.after}));
      if(!res.ok) throw new Error(tr("진행 설명을 읽지 못했어요."));
      const {entries}=await res.json();
      if(deskId!==run.deskId || progressLogs.get(run.id)!==log) return;
      if(!entries.length) throw new Error(tr("진행 설명을 다시 확인하고 있어요."));
      log.entries.push(...entries);
      log.after=entries.at(-1).seq;
    }
  }catch{
    setTimeout(()=>{log.loading=false;if(progressLogs.get(run.id)===log) syncProgress();},2500);
    return;
  }
  log.loading=false;
  if(!dragging) render();
}
document.addEventListener('toggle',ev=>{
  if(ev.target.matches('details[data-progress-archive]') && ev.target.open) syncProgress();
},true);
function progressParagraph(p,last,mentions){
  const stage={draft:tr("원안"),review:tr("교차 리뷰"),synthesis:tr("최종 정리"),version:tr("첫 판본"),response:tr("합의 응답"),
    reviewOpening:tr('첫 독립 리뷰'),reviewExchange:tr('교차 리뷰')}[p.stage];
  return `<div class="progress-note" data-progress-seq="${p.seq}" data-read-key="progress-${p.seq}" ${last?'data-progress-tail':''}>${stage?`<small>${escape(names[p.author])} · ${stage}</small>`:''}<p>${progressText(p.text,mentions)}</p></div>`;
}
function turnTokenUsage(run){
  const totals=run.usageTotals;
  if(!totals)return '';
  const compact=n=>{
    if(n==null)return '—';
    if(n<1000)return String(n);
    const millions=n>=1_000_000;
    return Math.round(n/(millions?100_000:100))/10+(millions?'m':'k');
  };
  const {inputTokens,cachedInputTokens,outputTokens}=totals;
  const label=tr('확인된 토큰 합계')+' · '+tokenLine(inputTokens,cachedInputTokens,outputTokens,false);
  const costLabel=escape(tr('예상 API 비용 보기'));
  return `<span class="turn-token-usage"><span class="visually-hidden">${escape(label)}</span><span aria-hidden="true" title="${escape(label)}">${compact(inputTokens)}(${compact(cachedInputTokens)}) | ${compact(outputTokens)}</span><button type="button" class="turn-cost-button" data-action="apiCost" data-id="${escape(run.id)}" aria-label="${costLabel}" title="${costLabel}" aria-haspopup="dialog">$</button></span>`;
}
function notebook(task,runs){
  const entries=all('entries');
  const byRun=new Map();
  for(const e of entries){if(!byRun.has(e.runId))byRun.set(e.runId,[]);byRun.get(e.runId).push(e);}
  const history=(byRun.get(null)||[]).map(e=>{
    const when=['defer','reject','sync'].includes(e.kind)?`<time class="time" datetime="${escape(e.createdAt)}">${escape(stamp(e.createdAt))}</time> · `:'';
    return `<p>${when}${escape(e.text)}</p>`;
  }).join('');
  const cards=runs.map(r=>{
    const mentions=mentionsByRun.get(r.id);
    const progress=progressLogs.get(r.id)?.entries || [];
    const entries=byRun.get(r.id)||[];
    const completedBuild=r.purpose==='agreedBuild'&&buildInfo(r.id)?.phase==='done'&&entries.some(e=>e.id===r.resultEntryId);
    if(interrupted(r)) entries.sort((a,b)=>Number(b.id===r.resultEntryId)-Number(a.id===r.resultEntryId));
    const ordered=active(r) && progress.length?[...entries,...progress].sort((a,b)=>a.seq-b.seq):entries;
    let rows=ordered.map(e=>{
      if(!e.kind) return progressParagraph(e,e===progress.at(-1),mentions);
      const m=state.supplements.find(a=>a.entryId===e.id);
      const controls=!task.deferredAt&&m&&['held','unconfirmed','pending'].includes(m.status)?button('discard',tr("예약 지우기"),'text-button',m.id)+(m.status!=='pending'?button('reuse',tr("본문 다시 쓰기"),'text-button',e.id):''):'';
      const question=e.kind==='question' && state.questions.find(q=>q.runId===r.id);
      const choices=decisionChoices(question);
      const canAdopt=!task.deferredAt && ['answer','result'].includes(e.kind);
      const canShare=['result','question'].includes(e.kind);
      const menu=canShare?`<div class="entry-share-actions">${button('entryCopy',tr('복사'),'small',e.id,'copy')}
        <details class="entry-share" data-entry="share-${escape(e.id)}"><summary class="small" aria-label="${escape(tr('답변 더보기'))}" title="${escape(tr('답변 더보기'))}">⋯</summary>
        <div class="entry-share-menu">${button('entryExport',tr('답변 내보내기…'),'text-button',e.id,'export')}${button('copyRecordRef',tr('이 답변 참조 복사'),'text-button',e.id,'link')}</div></details></div>`:'';
      const tools=(e.artifacts?button('artifacts',tr('변경 내용'),'small',e.id,'diff'):'')+
        (canAdopt?button('adopt',tr('프로젝트 결정으로 기록'),'text-button',e.id,'bookmark'):'')+menu;
      const reviewRecord=r.purpose==='consensusReview' && e.id===r.resultEntryId?reviewNotebook(r):'';
      const entryTools=tools?`<div class="entry-tools">${tools}</div>`:'';
      if(completedBuild&&e.id===r.resultEntryId)return `<div data-read-key="${escape(e.id)}" data-outcome class="turn-entry from-ai">${buildCard(r,fileLinks(e)+entryTools)}</div>`;
      return `<div data-read-key="${escape(e.id)}" ${e.id===r.resultEntryId?'data-outcome':''} class="turn-entry ${e.author==='user'?'from-user':'from-ai'}"><small>${escape(e.author==='user'?tr("나"):e.author==='system' && r.purpose==='consensusReview'?tr('합의 리뷰'):names[e.author]||e.author)} · ${escape(tr(kindNames[e.kind]) || tr("추가 지시"))}${m?' · '+escape(tr(deliveryNames[m.status])):''}</small>${reviewRecord}${entryBody(e)}${choices}${fileLinks(e)}${entryTools}${controls}</div>`;
    }).join('');
    if(r.purpose==='consensusReview' && !r.resultEntryId) rows+=reviewNotebook(r);
    if(isStaged(r.purpose)) rows+=designPanel(r);
    if(r.purpose==='agreedBuild'&&!completedBuild)rows+=buildCard(r);
    if(r.purpose==='consensus' && ['agreed','userDecided'].includes(r.outcome) && r.resultEntryId && canStartDesignBuild(task))
      rows+=button('buildStart',tr("이 설계로 구현 합의"),'small',r.resultEntryId);
    if(interrupted(r) && r.progressSeq) rows+=`<details id="progress-${escape(r.id)}" data-progress-archive data-entry="progress-${escape(r.id)}"><summary>${tr("중단 전 진행 설명")}</summary>${progress.map(p=>progressParagraph(p,false,mentions)).join('')}</details>`;
    const statusName=runStatus(r);
    const elapsed=Math.max(0,Math.floor(((active(r)?Date.now():Date.parse(r.updatedAt))-Date.parse(r.createdAt))/1000));
    const skillBase=r.skillNames && snapshotDesk===r.deskId ? tr('스킬 목록 ({count})',{count:r.skillNames.length}) : tr("스킬 목록");
    const skillLabel=snapshotDesk===r.deskId && r.subagentCount ? tr('{label} · 하위 에이전트 호출 {count}',{label:skillBase,count:r.subagentCount}) : skillBase;
    return `<article class="turn ${escape(r.provider)}" ${active(r)?'data-live':''} id="turn-${escape(r.id)}"><header data-read-key="heading-${escape(r.id)}"><b>${face(r.provider,r.status==="completed"?"done":r.status==="question"?"raised":"base")}${escape(names[r.provider])} · ${escape(runPurpose(r))}</b>${completedBuild?'':badge(statusName,runTone(r))}<small>${time(r.createdAt)} · ${elapsed<60?tr('{count}초',{count:elapsed}):tr('{count}분',{count:Math.floor(elapsed/60)})} · ${escape(r.model||tr("기본 모델"))} · ${escape(r.effort||tr("기본 강도"))}${r.fast?' · '+tr('Fast 요청'):''}</small></header>${rows}<footer>${button('activity',tr('상세 활동 {count}개',{count:r.activityCount||0}),'text-button',r.id,'list')}${button('output',tr("CLI 출력"),'text-button',r.id,'terminal')}${button('skills',skillLabel,'text-button',r.id,'book')}${turnTokenUsage(r)}</footer></article>`;
  }).join('');
  const emptyHint=task.deferredAt?'':task.owner?tr("아래 입력창에 첫 지시를 적어 주세요."):tr("작업을 맡길 AI 좌석에 공책을 놓아 주세요.");
  return `<div class="section-head notebook-head"><h2>${tr("작업 공책")}</h2><span class="cap">${tr('{count}차례',{count:runs.length})}</span></div>`+requestView.notebook(task.externalRequest,task)+(cards||`<div class="notebook-empty"><img class="empty-art" src="/spots/empty-notebook.webp" width="640" height="400" alt=""><b>${tr("아직 대화가 없어요.")}</b>${emptyHint?`<p>${emptyHint}</p>`:''}</div>`)+(history?`<details data-entry="other-${task.id}"><summary>${tr("공책 이동과 기타 기록")}</summary>${history}</details>`:'');
}
// The input grows with its content up to the CSS max-height, then scrolls.
function fitMessage(){
  const m=$('#message');if(!m||$('#composer').hidden)return;
  m.style.height='auto';
  m.style.height=(m.scrollHeight+m.offsetHeight-m.clientHeight)+'px';
}
let mentionCompletion;
function answerPurpose(q){
  const d=draft(q.deskId);
  return d.answerQuestion===q.id?d.answerPurpose:undefined;
}
function answerPurposeField(q){
  const current=state.runs.find(r=>r.id===q.runId);
  const keep=current?tr('기존 작업 유지 · {purpose}',{purpose:runPurpose(current)}):tr('기존 작업 유지');
  return `<label class="answer-purpose">${tr('답변 후 작업')} <select name="answerPurpose" data-answer-question="${escape(q.id)}">${options([['',keep],['chat',tr('설계')],['implement',tr('구현')]],answerPurpose(q)||'')}</select></label>`;
}
document.addEventListener('change',ev=>{
  const id=ev.target.dataset.answerQuestion;
  if(!id)return;
  const q=openQuestion();
  if(q?.id!==id)return;
  const d=draft(q.deskId);
  d.answerQuestion=id;d.answerPurpose=ev.target.value||undefined;
  for(const select of document.querySelectorAll(`[data-answer-question="${CSS.escape(id)}"]`))select.value=ev.target.value;
  saveDraft(q.deskId);
});
function decisionChoices(q){
  if(!q)return '';
  const open=q.status==='open'&&!tasksById.get(q.deskId)?.deferredAt;
  if(q.questions?.length || (open && questionItems(q).length))return '';
  const choices=q.options||[];
  if(open)return answerPurposeField(q)+(choices.length?`<div class="decision-choices" data-question="${escape(q.id)}">${choices.map(o=>button('choice',o,'choice',o)).join('')}</div>`:'');

  const answer=q.status==='answered'?q.answerText:null;
  const selected=answer?choices.findIndex(option=>option.trimEnd()===answer):-1;
  const list=choices.map((option,index)=>index===selected
    ? `<li><strong>✓ ${escape(option)} · ${tr('선택함')}</strong></li>`
    : `<li>${escape(option)}</li>`).join('');
  return (list?`<div class="decision-record"><b>${tr('선택지')}</b><ul>${list}</ul></div>`:'')+
    (answer&&selected===-1?`<div class="decision-record"><b>${tr('내 답변')}</b><div>${escape(answer)}</div></div>`:'');
}
function seatSessionRun(provider){
  const seat=state.seats.find(s=>s.deskId===deskId && s.provider===provider);
  if(!seat?.sessionId)return;
  const run=state.runs.findLast(r=>r.deskId===deskId && r.provider===provider && r.sessionId===seat.sessionId && !isStaged(r.purpose) && r.purpose!=='agreedBuild' && r.purpose!=='auto');
  const config=savedModelSetting(deskId,provider,run?.modelKind);
  const model=config?.model ?? (seat.model || state.providers[provider]?.defaultModel || '');
  if(run?.model===model)return run;
}
let composerDecision;
function updateComposer(task){
  const form=$('#composer');form.hidden=!task || !!task.deferredAt;
  if(form.hidden){$('#consensusChoices').hidePopover();composingDesk=null;mentionCompletion?.update();return;}
  const d=draft(),run=last('runs'),q=openQuestion(),changedDesk=composingDesk!==deskId;
  if(d.answerQuestion!==q?.id){d.answerQuestion=undefined;d.answerPurpose=undefined;}
  if(changedDesk){$('#message').value=d.text;composingDesk=deskId;}
  if(d.revision!==null && d.revision!==task.revision && !d.sending && (d.text || d.files.length) && d.targetRef!==reference()?.id) d.acknowledge=true;
  d.revision=task.revision;d.targetRef=reference()?.id;
  if(d.owner!==task.owner){
    if(d.owner && (d.text || d.files.length)) d.acknowledge=true;
    d.owner=task.owner;
  }
  const workModel=currentCallModel(run,task.owner);
  const recipient=task.owner?`${face(task.owner)}<b>${escape(names[task.owner]||task.owner)}</b>${workModel?`<span>${escape(workModel)}</span>`:''}`:tr("좌석 선택 대기");
  if($('#modelButton').innerHTML!==recipient) $('#modelButton').innerHTML=recipient;
  $('#modelButton').classList.toggle('codex',task.owner==='codex');$('#modelButton').classList.toggle('claude',task.owner==='claude');
  $('#modelButton').disabled=!task.owner;
  const message=$('#message');
  message.placeholder=q?tr('{who}의 질문에 답변하기',{who:names[q.provider]}):task.owner?tr(active(run)?'{who}에게 추가 지시하기…':'{who}에게 지시하기…',{who:names[task.owner]}):tr("좌석에 공책을 놓고 지시하기…");
  const mentions=q && mentionsByRun.get(q.runId);
  const build=active(run)&&run.purpose==='agreedBuild'?buildInfo(run.id):null;
  const recipientAction=buildRecipient(build),target=recipientAction?JSON.stringify(recipientAction):null;
  const groups=q?questionItems(q):recipientAction?.action==='answer'?build.questions:[];
  const grouped=!!groups?.length&&!d.retry?.uncertain;
  const decision=$('#decisionPrompt'),requestId=q?.id||(grouped?build.questionId:'');
  if(grouped && d.groupAttachments?.id!==requestId)d.groupAttachments={id:requestId,files:[]};
  if(!grouped)delete d.groupAttachments;
  const files=(d.groupAttachments||d).files;
  const key=requestId?[getLanguage(),requestId,grouped,mentions?.key].join('/'):'';
  if(decision.dataset.key!==key){
    decision.dataset.key=key;composerDecision=null;
    const provider=q?.provider;
    const label=provider?tr('{who}의 결정 요청',{who:names[provider]||'AI'}):tr('구현 합의')+' · '+tr('결정 요청');
    const heading=`<p class="decision-from">${icon('hand')}${face(provider,"raised")}<b>${escape(label)}</b>`;
    if(grouped){
      decision.innerHTML=heading+'</p><fieldset class="decision-fields"></fieldset>'+(q?answerPurposeField(q):'');
      composerDecision=mountDecisionSteps(decision.querySelector('fieldset'),groups,requestId,()=>updateComposer(currentTask()),q?.options);
    }else decision.innerHTML=q?heading+`<span>${q.options?.length?tr("선택하면 바로 보내요. 다른 답은 아래에 적어 주세요."):tr("아래에 직접 답해 주세요.")}</span></p><div class="decision-question">${responseBody(q.text,deskId,mentions)}</div>${decisionChoices(q)}`:'';
  }
  message.hidden=grouped;
  if(q) for(const choice of document.querySelectorAll('[data-action="choice"],[data-answer-question]')) choice.disabled=d.sending || !available(q.provider) || task.done;
  const chips=files.map(f=>{
    const preview=f.id && f.mime?.startsWith('image/')?attachmentPreview(f,'/api/attachment?'+new URLSearchParams({id:f.id,deskId})):'';
    return `<span class="chip">${preview}${escape(f.name)} · ${Math.ceil(f.size/1024)} KiB ${f.loading?tr("전송 중"):f.error?escape(f.error):''}${f.error?button('retryFile',tr("다시 첨부"),'text-button',f.key):''}${iconButton('removeFile',tr('{name} 첨부 빼기',{name:f.name}),'x',{id:f.key})}</span>`;
  }).join('');
  if($('#chips').innerHTML!==chips) $('#chips').innerHTML=chips;
  const ready=!!(task.owner && available(task.owner) && !task.done && run?.status!=='uncertain' && !run?.stopping && !d.sending && !files.some(f=>f.error || f.loading));
  const jointActive=active(run) && (isStaged(run.purpose)||run.purpose==='agreedBuild');
  const mode=$('#collaborationMode');
  mode.hidden=active(run)||!!q||task.done;
  mode.disabled=!task.owner||d.sending||!!d.retry?.uncertain;
  $('#buildMode').disabled=mode.disabled||characters.some(id=>!available(id))||d.files.some(f=>f.error||f.loading);
  const building=d.joint==='build',joint=d.joint==='joint'||d.joint===true,agreeing=d.joint==='consensus',independent=d.joint==='independentReview';
  const review=d.joint==='consensusReview' && d.reviewSelection;
  const hasReviewMaterials=!!(review && (review.paths.length || review.entryId || d.files.length));
  const reviewEntry=review?.entryId && all('entries').find(e=>e.id===review.entryId);
  $('#consensusReviewMode').disabled=mode.disabled;
  $('#consensusReviewMode').setAttribute('aria-pressed',String(!!review));
  $('#reviewSelection').hidden=!review||mode.hidden;
  $('#editReviewSelection').disabled=mode.disabled;
  $('#reviewSelectionSummary').textContent=review?[tr(reviewTypes[review.type]),...review.paths,reviewEntryLabel(reviewEntry)].filter(Boolean).join(' · '):'';
  if(!d.text.trim())d.buildTarget=target;
  if(d.buildTarget!==undefined&&d.buildTarget!==target&&d.text.trim())d.acknowledge=true;
  $('#files').disabled=!!build||d.sending;
  $('#buildPlanChoice').hidden=!building||mode.hidden;
  $('#buildPlanOnly').checked=!!d.planOnly;
  $('#buildMode').setAttribute('aria-pressed',String(building));
  const ref=building&&buildReference(d);
  $('#clearBuildReference').hidden=!building||!ref||d.rejectedRef!==ref.id||!!d.designRef;
  const hint=$('#buildHint');
  hint.hidden=grouped||(!building&&!build);
  hint.textContent=build?(recipientAction?.action==='answer'?build.message:tr("지시를 추가하면 두 AI가 계획을 다시 확인해요.")):
    building?(tr('{writer}가 파일을 고치고 {reviewer}가 검토해요.',{writer:names[task.owner],reviewer:names[characters.find(id=>id!==task.owner)]})+(ref?' · '+tr('참고할 답변:')+' '+ref.text.slice(0,55):'')):'';

  mode.classList.toggle('is-selected',!!d.joint);
  $('#clearCollaborationMode').hidden=!d.joint;
  $('#designMode').setAttribute('aria-pressed',String(joint));
  const turns=$('#consensusTurns');
  $('#planMode').setAttribute('aria-pressed',String(agreeing));
  $('#independentReviewMode').setAttribute('aria-pressed',String(independent));
  if(changedDesk||mode.hidden||mode.disabled)$('#consensusChoices').hidePopover();
  turns.hidden=mode.hidden||!agreeing;turns.disabled=mode.disabled;turns.textContent=tr('응답 최대 {count}턴',{count:d.turns||4});
  const detail=$('#modeDetail');
  detail.hidden=!d.joint;
  detail.textContent=joint?tr('방향 비교 · 최종 정리 {who}',{who:names[task.owner]||tr('좌석 선택')}):agreeing?tr("설계 합의"):building?tr("구현 합의"):independent?tr('독립 리뷰'):review?tr('합의 리뷰'):'';
  $('#send').disabled=!ready || !(d.text.trim() || d.files.length);
  $('#send').textContent=d.acknowledge?tr("수신자 확인"):q?tr("답변 보내기"):run?.status==='queued'?tr("대기 지시에 추가"):run?.status==='running'?(run.canSteer?tr("현재 실행에 보내기"):tr("다음 차례에 보내기")):tr("보내기");
  $('#halt').hidden=!active(run);$('#halt').disabled=!!run?.stopping;
  $('#replaceRun').hidden=run?.status!=='running';$('#replaceRun').disabled=$('#send').disabled;
  $('#nextRun').hidden=run?.status!=='running'||!run.canSteer;$('#nextRun').disabled=$('#send').disabled;
  if(build){
    $('#send').textContent=d.acknowledge?tr("보낼 대상 확인"):recipientAction?.action==='answer'?tr("답변 보내기"):tr("지시 추가");
    $('#send').disabled=!ready||!d.text.trim()||!!d.files.length||!recipientAction;
    $('#replaceRun').hidden=$('#nextRun').hidden=true;message.placeholder=recipientAction?.action==='answer'?tr("위 질문에 답변하기…"):tr("다음 단계에 반영할 지시…");
  }else if(jointActive){
    $('#send').disabled=true;$('#send').textContent=run.purpose==='agreedBuild'?tr("구현 합의 중"):run.purpose==='consensus'?tr("설계 합의 중"):run.purpose==='consensusReview'?tr('합의 리뷰 중'):tr("방향 비교 중");$('#replaceRun').hidden=$('#nextRun').hidden=true;
    message.placeholder=tr("다음 지시 초안…");
  }else if(review && !mode.hidden){
    const missing=characters.filter(id=>!available(id));
    $('#send').disabled=!ready||!!missing.length||(!hasReviewMaterials && (review.type==='implementation'||!d.text.trim()));
    $('#send').textContent=missing.length?tr('{providers} 연결 필요',{providers:missing.map(id=>names[id]||id).join(' · ')}):
      d.acknowledge?tr('수신자 확인'):tr('합의 리뷰 시작');
    message.placeholder=tr('두 AI가 확인할 내용이나 질문을 적어 주세요.');
  }else if(independent && !mode.hidden){
    $('#send').textContent=d.acknowledge?tr("수신자 확인"):tr('독립 리뷰 시작');
    message.placeholder=tr('검토할 파일이나 요구사항을 적어 주세요.');
  }else if(d.joint && !mode.hidden){
    const missing=characters.filter(id=>!available(id));
    $('#send').disabled ||= !!missing.length||(building&&!d.text.trim());
    $('#send').textContent=missing.length?tr('{providers} 연결 필요',{providers:missing.map(id=>names[id]||id).join(' · ')}):d.acknowledge?tr("수신자 확인"):agreeing?tr("설계 합의 시작"):building?tr("구현 합의 시작"):tr("방향 비교 시작");
  }
  if(d.retry?.uncertain&&d.text.trim()&&!d.sending){$('#send').disabled=false;$('#send').textContent=tr("전송 결과 확인");}
  if(grouped){
    decision.querySelector('.decision-fields').disabled=d.sending||task.done;
    $('#send').disabled=!ready||!composerDecision.value;
    $('#send').textContent=tr('답변 보내기');
  }
  $('#message').readOnly=d.sending;saveDraft();fitMessage();mentionCompletion?.update();
}
function selectDesignMode(mode){
  const d=draft();
  d.joint=d.joint===mode?false:mode;
  d.designRef=null;d.planOnly=false;delete d.reviewSelection;
  d.buildRef=d.joint==='build'?all('entries',deskId).filter(e=>e.kind==='result').at(-1)?.id:null;
  $('#consensusChoices').hidePopover();
  updateComposer(currentTask());
  $('#message').focus();
}
function reviewEntryLabel(entry){
  if(!entry)return '';
  const text=entry.text.trim().replace(/\s+/gu,' ');
  return (names[entry.author]||tr(entry.author==='system'?'합의 리뷰':'나'))+' · '+text.slice(0,80)+(text.length>80?'…':'');
}
function chooseReviewTarget(){
  const targetDesk=deskId,d=draft();
  const selection=d.joint==='consensusReview'?d.reviewSelection:null;
  const entries=all('entries').filter(e=>e.kind==='result' || e.kind==='answer').reverse();
  const empty=tr('선택 안 함');
  const types=[['',tr('대상 유형 선택')],...Object.entries(reviewTypes).map(([value,label])=>[value,tr(label)])];
  const records=[['',empty],...entries.map(entry=>[entry.id,reviewEntryLabel(entry)])];
  $('#consensusChoices').hidePopover();
  modal(tr('합의 리뷰'),
    field(tr('검토 대상 유형'),`<select name="reviewType" required>${options(types,selection?.type||'')}</select>`)+
    field(tr('프로젝트 파일 경로'),area('reviewPaths',selection?.paths.join('\n')||'','maxlength=65536 aria-describedby="reviewPathsHint"'))+
    `<p id="reviewPathsHint" class="form-hint">${escape(tr('파일을 검토하려면 작업 폴더 기준 경로를 한 줄에 하나씩 적어 주세요. 첨부는 입력창에서 추가하거나 뺄 수 있어요.'))}</p>`+
    field(tr('이 공책의 답변'),`<select name="reviewEntry">${options(records,selection?.entryId||'')}</select>`)+
    (d.files.length?`<p class="form-hint">${escape(tr('첨부 자료'))} · ${d.files.map(file=>escape(file.name)).join(', ')}</p>`:''),
    tr('검토 대상 확인'),form=>{
      if(deskId!==targetDesk || active(last('runs')) || openQuestion()) throw new Error(tr('현재 작업 상태를 확인하고 다시 선택해 주세요.'));
      d.joint='consensusReview';d.planOnly=false;d.designRef=null;d.buildRef=null;
      d.reviewSelection={type:form.get('reviewType'),entryId:form.get('reviewEntry'),
        paths:[...new Set(form.get('reviewPaths').split(/\r?\n/).map(path=>path.trim()).filter(Boolean))]};
      return ()=>{updateComposer(currentTask());$('#message').focus();};
    },tr('취소'));
}
$('#consensusReviewMode').onclick=$('#editReviewSelection').onclick=chooseReviewTarget;
$('#designMode').onclick=()=>selectDesignMode('joint');
$('#planMode').onclick=()=>selectDesignMode('consensus');
$('#independentReviewMode').onclick=()=>selectDesignMode('independentReview');
$('#clearCollaborationMode').onclick=()=>selectDesignMode(false);
$('#buildMode').onclick=()=>selectDesignMode('build');
$('#buildPlanOnly').onchange=ev=>{draft().planOnly=ev.target.checked;updateComposer(currentTask());};
$('#clearBuildReference').onclick=()=>{
  const d=draft();d.buildRef=null;d.rejectedRef=null;updateComposer(currentTask());$('#message').focus();
};
$('#consensusTurns').onclick=()=>{const d=draft();d.turns={2:4,4:6,6:2}[d.turns||4];updateComposer(currentTask());};
async function sendMessage(mode){
  const task=currentTask(),d=draft();
  if(!task || task.deferredAt || $('#send').disabled || d.sending) return;
  if(!composerDecision && d.acknowledge && !d.retry?.uncertain){
    const run=last('runs'),target=active(run)?buildRecipient(buildInfo(run.id)):null;
    d.buildTarget=target?JSON.stringify(target):null;
    d.acknowledge=false;toast(tr("보낼 대상과 내용을 확인하고 다시 눌러 주세요."));updateComposer(task);return;
  }
  if(composerDecision){
    const group=composerDecision,q=openQuestion(),run=last('runs');
    const api=q?'answer':'buildAction',text=group.value;
    const buildTarget=!q&&buildRecipient(buildInfo(run.id));
    if(!q&&buildTarget?.action!=='answer')return;
    const attachments=d.groupAttachments;
    const body=q?{questionId:q.id,text,files:attachments.files.map(f=>f.id),purpose:answerPurpose(q)}:
      {deskId,...buildTarget,text,requestId:buildTarget.questionId};
    d.sending=true;updateComposer(task);
    try{
      try{await post(api,body);}
      catch(error){
        // Both answer endpoints deduplicate by question or request ID if the reply was lost.
        if(!(error instanceof TypeError))throw error;
        await post(api,body);
      }
      group.clear();attachments.files=[];saveDraft(task.id);
    }catch(error){
      toast(error.message);
    }finally{
      try{await refresh(true);}finally{d.sending=false;if(task.id===deskId)updateComposer(currentTask());}
    }
    return;
  }
  const run=last('runs'),q=openQuestion(),files=d.files.map(f=>f.id);
  const reviewing=d.joint==='consensusReview' && !active(run) && !q;
  const text=d.text.trimEnd() || tr(reviewing?'선택한 대상을 검토해 주세요.':'첨부 자료를 확인해 주세요.');
  let api,body;
  if(active(run)&&run.purpose==='agreedBuild'){
    const target=buildRecipient(buildInfo(run.id));
    api='buildAction';body={deskId,...target,text,files};
  }else if(q){api='answer';body={questionId:q.id,text,files,purpose:answerPurpose(q)};}
  else if(active(run)){
    api='supplement';body={runId:run.id,text,files,mode:mode||(run.status==='queued'?'append':run.canSteer?'steer':'next')};
  }else{
    const independent=d.joint==='independentReview';
    api=d.joint&&!independent?'startDesign':'submit';
    body={deskId,provider:task.owner,toOwner:true,revision:task.revision,expectedOwner:task.owner,prompt:text,files,
      ...(independent?{purpose:'projectReview',independentReview:true}:{purpose:'auto',refId:reference()?.id})};
    if(d.joint==='build'){
      api='startBuild';Object.assign(body,{refId:buildReference(d)?.id||null,fromDesign:!!d.designRef,scope:d.planOnly?'plan':'implement'});
    }
    if(d.joint==='consensus') Object.assign(body,{mode:'consensus',maxTurns:d.turns||4});
    if(reviewing){
      const {type,paths,entryId}=d.reviewSelection;
      api='startConsensusReview';
      const materials=paths.map(path=>({path}));
      if(entryId)materials.push({entryId});
      body={deskId,provider:task.owner,revision:task.revision,expectedOwner:task.owner,prompt:text,type,files,materials};
    }
  }
  const signature=JSON.stringify([api,body]);
  if(d.retry?.uncertain){
    const previous=d.retry.body;
    const retryText=d.retry.preservesIndent?text:text.trimStart();
    if((previous.prompt || previous.text)===retryText && JSON.stringify(previous.files)===JSON.stringify(files)){
      api=d.retry.api;body=previous;
    }else{toast(tr("이전 요청의 수락 여부를 공책에서 확인하고 변경한 지시를 다시 보내 주세요."));d.retry=null;return;}
  }
  if(!d.retry?.uncertain && d.retry?.signature!==signature) d.retry={signature,id:crypto.randomUUID(),api,body,preservesIndent:true};
  body.requestId=d.retry.id;d.sending=true;updateComposer(task);
  try{
    await post(api,body);
    d.text='';d.files=[];d.retry=null;d.joint=false;d.planOnly=false;d.designRef=null;d.buildTarget=null;d.acknowledge=false;delete d.reviewSelection;saveDraft(task.id);
    if(task.id===deskId) $('#message').value='';
    await refresh(true);
  }catch(err){
    if(api==='startBuild'&&err.code==='unagreed_design')d.rejectedRef=body.refId;
    if(d.retry)d.retry.uncertain=err instanceof TypeError;
    toast(err.message);await refresh(true);
  }finally{d.sending=false;if(task.id===deskId)updateComposer(currentTask());}
}
async function uploadFile(deskId,file){
  const res=await fetch('/api/upload?'+new URLSearchParams({deskId,name:file.name}),{method:'POST',body:file});
  const data=await res.json();
  if(!res.ok)throw new Error(data.error);
  return data.result;
}
async function attachFiles(files){
  const task=currentTask();if(!task||task.deferredAt)return;
  const id=task.id,d=draft(id);
  const run=last('runs');if(active(run)&&run.purpose==='agreedBuild')return toast(tr("진행 중 지시에는 글만 보낼 수 있어요."));
  if(d.sending)return;
  const target=d.groupAttachments||d;
  if(target.files.length+files.length>8 || [...target.files,...files].reduce((sum,f)=>sum+f.size,0)>16*1024*1024){toast(tr("한 지시에 8개, 총 16 MiB까지 첨부할 수 있어요."));return;}
  const pending=files.map(file=>({key:crypto.randomUUID(),name:file.name,size:file.size,source:file,loading:true}));
  target.files.push(...pending);
  updateComposer(task);
  for(const f of pending){
    if(!target.files.includes(f))continue;
    const file=f.source;
    try{Object.assign(f,await uploadFile(id,file));if(!target.files.includes(f))await post('removeUpload',{deskId:id,id:f.id});
    }catch(err){f.error=err.message;toast(err.message);}
    finally{f.loading=false;if(id===deskId)updateComposer(currentTask());else saveDraft(id);}
  }
}
$('#composer').onsubmit=ev=>{ev.preventDefault();void sendMessage();};
$('#message').oninput=ev=>{draft().text=ev.target.value;updateComposer(currentTask());};
function applyMessageEdit(ev,edit){
  if(!edit)return false;
  const input=ev.currentTarget;
  ev.preventDefault();
  if((edit.start===edit.end && !edit.text) || input.value.length-(edit.end-edit.start)+edit.text.length>input.maxLength) return true;
  input.setSelectionRange(edit.start,edit.end);
  // Native editing keeps indentation and list breaks in the textarea's undo history.
  if(!document.execCommand(edit.text?'insertText':'delete',false,edit.text)){
    input.setRangeText(edit.text,edit.start,edit.end,'end');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  }
  if(edit.caret!==undefined) input.setSelectionRange(edit.caret,edit.caret);
  return true;
}
$('#message').onbeforeinput=ev=>{
  const input=ev.currentTarget;
  if(input.readOnly || !ev.cancelable || ev.isComposing || !['insertLineBreak','insertParagraph'].includes(ev.inputType)) return;
  applyMessageEdit(ev,listBreak(input.value,input.selectionStart,input.selectionEnd));
};
$('#message').onkeydown=ev=>{
  if(ev.isComposing || ev.keyCode===229 || mentionCompletion?.handleKey(ev))return;
  const input=ev.currentTarget;
  if(ev.key==='Tab' && !input.readOnly && !ev.ctrlKey && !ev.altKey && !ev.metaKey){
    applyMessageEdit(ev,tabEdit(input.value,input.selectionStart,input.selectionEnd,ev.shiftKey));
  }
  if(ev.key==='Enter' && !ev.shiftKey){ev.preventDefault();void sendMessage();}
};
addEventListener('resize',fitMessage);
$('#modelButton').onclick=()=>showSettings(currentTask().owner);
$('#halt').onclick=()=>{const run=last('runs');confirmAction(tr("실행 중단"),tr("이미 수정한 파일과 작성 중인 지시는 남아요."),tr("중단"),()=>post('cancel',{runId:run.id}));};
$('#nextRun').onclick=()=>void sendMessage('next');
$('#replaceRun').onclick=()=>void sendMessage('replace');
$('#files').onchange=ev=>{void attachFiles([...ev.target.files]);ev.target.value='';};
$('#composer').onpaste=ev=>{const files=[...ev.clipboardData.files];if(files.length){ev.preventDefault();void attachFiles(files);}};
$('#composer').ondragover=ev=>{if(ev.dataTransfer.types.includes('Files'))ev.preventDefault();};
$('#composer').ondrop=ev=>{if(ev.dataTransfer.files.length){ev.preventDefault();void attachFiles([...ev.dataTransfer.files]);}};

function openOutput(id,mode){
  if(!id || (output?.id===id && output.mode===mode)){output=null;$('#activityPane').hidden=true;return;}
  output={id,mode,deskId,after:0};$('#activityPane pre').textContent='';
  const usage=$('#runUsage');
  usage.hidden=true;usage.open=false;
  if(mode==='activity')void loadRunUsage(output);
  updateOutput(currentTask(),true);
}
const usageStageNames={...purposes,'design.draft':'원안','design.review':'교차 리뷰','design.synthesis':'종합',
  'design.version':'첫 판본','design.response':'합의 응답','build.plan':'구현 계획','build.checkPlan':'계획 검토',
  'build.implement':'단위 구현','build.review':'구현 검토',buildSummary:'합의 요약'};
function tokenLine(input,cached,outputTokens,showRatio=true) {
  const n=value=>value==null?tr("미확인"):value.toLocaleString(getLanguage());
  const ratio=showRatio && input>0 && cached!=null?' ('+Math.round(cached/input*100)+'%)':'';
  return tr('입력 {input} · 그중 캐시 읽기 {cached}{ratio} · 출력 {output}',{input:n(input),cached:n(cached),ratio,output:n(outputTokens)});
}
async function showApiCost(runId){
  const requestedDesk=deskId;
  const res=await fetch('/api/run-usage?'+new URLSearchParams({runId,includeTask:'1'}),{cache:'no-store'});
  if(!res.ok)throw new Error(tr('비용 기록을 읽지 못했어요.'));
  const {calls,taskUsage}=await res.json();
  if(requestedDesk!==deskId)return;
  const usd=new Intl.NumberFormat(getLanguage(),{style:'currency',currency:'USD',currencyDisplay:'narrowSymbol',minimumFractionDigits:2,maximumFractionDigits:4});
  const money=amount=>amount>0 && amount<0.0001?tr('{amount} 미만',{amount:usd.format(0.0001)}):usd.format(amount);
  const priced=calls.filter(c=>Number.isFinite(c.estimatedCostUsd));
  const total=priced.reduce((sum,c)=>sum+c.estimatedCostUsd,0);
  const amount=priced.length?tr('약 {amount}',{amount:money(total)}):tr('비용을 계산할 기록이 부족해요.');
  const coverage=tr('기록된 호출 {total}회 중 {priced}회 환산',{total:calls.length,priced:priced.length});
  const rows=calls.map(c=>{
    const model=c.costReferenceModel?tr('{model} 단가 기준',{model:c.costReferenceModel}):c.model;
    const label=[tr(usageStageNames[c.stage])||c.stage,names[c.provider]||c.provider,model].filter(Boolean).join(' · ');
    const value=Number.isFinite(c.estimatedCostUsd)?money(c.estimatedCostUsd):tr('미확인');
    return `<li><span>${escape(label)}</span><b>${escape(value)}</b></li>`;
  }).join('');
  const notes=[tr('이 차례에서 지금까지 기록한 사용량을 미국 달러로 환산한 금액이에요. 실제 청구액은 달라질 수 있어요.')];
  if(calls.some(c=>c.provider==='codex'))notes.push(tr('Codex는 부모 스레드 사용량에 표준 단문맥 단가를 적용해요. Fast와 장문맥 할증은 제외해요.'));
  if(calls.some(c=>c.provider==='claude' && c.costReferenceModel))notes.push(tr('Claude가 비용을 보고하지 않은 호출은 표시된 모델의 단가와 5분 캐시 쓰기를 기준으로 계산해요.'));
  const groups=taskUsage.groups.map(g=>{
    const effort=g.effort??tr('미확인');
    const title=[names[g.provider]||g.provider,g.model||tr('모델 미확인'),tr('추론 강도 {level}',{level:effort||tr('도구 기본값')})].join(' · ');
    return `<li><div><strong>${escape(title)}</strong><small>${escape(tokenLine(g.inputTokens,g.cachedInputTokens,g.outputTokens,false))}</small></div><span>${escape(tr('호출 {count}회',{count:g.calls}))}</span></li>`;
  }).join('');
  const tokens=taskUsage.totalTokens==null?tr('미확인'):taskUsage.totalTokens.toLocaleString(getLanguage());
  const taskCost=taskUsage.pricedCalls?tr('약 {amount}',{amount:money(taskUsage.estimatedCostUsd)}):tr('미확인');
  const taskCoverage=tr('기록된 호출 {total}회 중 {priced}회 환산',{total:taskUsage.calls,priced:taskUsage.pricedCalls});
  const taskSection=`<section class="task-usage"><h3>${escape(tr('이 일감의 누적 사용량'))}</h3>
    <p>${escape(tr('누적 토큰 {count}',{count:tokens}))}</p>
    <ul class="cost-calls">${groups}</ul>
    ${taskUsage.partialTokens?`<p class="form-hint">${escape(tr('일부 토큰 수가 없어 확인된 수치만 합산했어요.'))}</p>`:''}
    <p class="task-cost-total"><strong>${escape(tr('총 예상 비용'))}</strong><b>${escape(taskCost)}</b></p>
    <p class="form-hint">${escape(taskCoverage)}</p></section>`;
  modal(tr('예상 API 비용'),`<p class="cost-amount">${escape(amount)}</p><p class="form-hint">${escape(coverage)}</p><ul class="cost-calls">${rows}</ul><p class="form-hint">${notes.map(escape).join(' ')}</p>${taskSection}`);
}
async function loadRunUsage(view){
  if(!view || view.mode!=='activity')return;
  if(view.loadingUsage){view.reloadUsage=true;return;}
  view.loadingUsage=true;
  const box=$('#runUsage'),summary=box.querySelector('summary'),list=box.querySelector('ol');
  try {
    const res=await fetch('/api/run-usage?'+new URLSearchParams({runId:view.id}));
    if(!res.ok)throw new Error();
    const {calls}=await res.json();if(view!==output)return;
    const sum=key=>{
      const values=calls.map(c=>c[key]).filter(v=>v!=null);
      return values.length?values.reduce((a,b)=>a+b,0):null;
    };
    const measured=calls.every(c=>c.inputTokens!=null && c.cachedInputTokens!=null && c.outputTokens!=null && c.status==='completed');
    const input=sum('inputTokens'),cached=sum('cachedInputTokens');
    summary.textContent=calls.length?tr('토큰 사용량')+' · '+(measured?'':tr('확인된 합계')+' · ')+tokenLine(input,cached,sum('outputTokens'),measured)+' · '+tr('호출 {count}회',{count:calls.length}):tr("이 차례에 기록된 토큰 사용량이 없어요.");
    if(calls.some(c=>c.provider==='codex'))summary.textContent+=' · '+tr('Codex는 부모 스레드 보고값');
    const states={running:tr("진행 중"),failed:tr("실패"),cancelled:tr("취소"),interrupted:tr("중단")};
    list.replaceChildren(...calls.map(c=>{
      const item=document.createElement('li');
      const kind=c.modelKind && modelKinds[c.modelKind];
      const stage=usageStageNames[c.stage]||c.stage;
      const fields=[tr(stage),kind && kind!==stage && tr(kind),names[c.provider]||c.provider,c.model,
        c.effort!=null && tr('추론 강도 {level}',{level:c.effort||tr('도구 기본값')}),c.resumed?tr("세션 재개"):tr("새 세션"),states[c.status],
        c.provider==='codex' && tr("부모 스레드 보고값"),
        tokenLine(c.inputTokens,c.cachedInputTokens,c.outputTokens)];
      if(c.cacheWriteTokens!=null)fields.push(tr('캐시 쓰기 {count}',{count:c.cacheWriteTokens.toLocaleString(getLanguage())}));
      if(c.reasoningOutputTokens!=null)fields.push(tr('추론 출력 {count}',{count:c.reasoningOutputTokens.toLocaleString(getLanguage())}));
      item.textContent=fields.filter(Boolean).join(' · ');
      return item;
    }));
    box.hidden=false;
  }catch{
    if(view===output){summary.textContent=tr("토큰 사용량을 읽지 못했어요.");list.replaceChildren();box.hidden=false;}
  }finally{
    view.loadingUsage=false;
    if(view===output && view.reloadUsage){view.reloadUsage=false;void loadRunUsage(view);}
  }
}
async function updateOutput(task,force=false){
  const pane=$('#activityPane'),o=output;
  if(!o || o.deskId!==task?.id){output=null;pane.hidden=true;return;}
  pane.hidden=false;const r=all('runs').find(r=>r.id===o.id);
  const skills=o.mode==='skills';
  const cli=o.mode==='output';
  $('#activityTitle').textContent=skills?tr("스킬 목록"):(cli?tr("CLI 출력"):tr("상세 활동"))+' · '+(names[r?.provider] || '');
  // activityCount leaves skill records out, so the skill list follows updatedAt.
  const mark=run=>skills?run?.updatedAt:cli?run?.cliOutputSeq:run?.activityCount;
  if(o.loading || (!force && o.count===mark(r) && o.status===r?.status))return;
  o.loading=true;
  const pre=$('#activityPane pre');
  try{
    o.count=mark(r);o.status=r?.status;
    if(skills){
      const res=await fetch('/api/skills?'+new URLSearchParams({runId:o.id}));
      if(!res.ok)throw new Error(tr("스킬 목록을 읽지 못했어요."));
      const body=await res.json();if(o!==output)return;
      const text=skillReport(r,body.skills,{...familiarNames,...names},body.subagents,body.subagentCoverageLimited);
      if(pre.textContent!==text)pre.textContent=text;
      return;
    }
    do{
      const res=await fetch((cli?'/api/cli-output?':'/api/activities?')+new URLSearchParams({runId:o.id,after:o.after}));
      if(!res.ok)throw new Error(tr("활동을 읽지 못했어요."));
      const {entries}=await res.json();if(o!==output)return;
      const follow=pre.scrollHeight-pre.clientHeight-pre.scrollTop<12;
      if(entries.length){
        if(cli && !o.after)pre.textContent='';
        if(cli && entries[0].seq>o.after+1)pre.append(tr('[이전 출력 생략]')+'\n');
        pre.append(entries.map(e=>time(e.createdAt)+'  '+(cli?(names[e.provider] || e.provider)+' · '+e.stream+'\n':'')+e.text+'\n').join(''));
        o.after=entries.at(-1).seq;
      }else if(cli && !o.after){
        pre.textContent=tr('기록된 CLI 출력이 없어요.');
      }
      if(cli && pre.textContent.length>120000) pre.textContent=tr('[이전 출력 생략]')+'\n'+pre.textContent.slice(-100000);
      if(follow)pre.scrollTop=pre.scrollHeight;
      if(entries.length<100)break;
    }while(output===o);
  }catch(err){
    o.count=-1;
    if(!skills)toast(err.message);
    else if(o===output)toast(pre.textContent=tr("스킬 목록을 읽지 못했어요."));
  }finally{
    o.loading=false;
    const latest=all('runs').find(run=>run.id===o.id);
    if(output===o && o.count!==-1 && latest && (o.count!==mark(latest) || o.status!==latest.status))void updateOutput(currentTask());
  }
}
const nativeNotifications=Boolean(window.desksTrayNotifications && window.chrome?.webview);
if(nativeNotifications){
  window.desksReloadScreen=()=>{
    if(document.querySelector('dialog[open]')) return toast(tr('열린 창을 닫은 뒤 화면을 새로고침해 주세요.'));
    if(!prepareReload()) return toast(tr('초안이나 첨부를 보존할 수 없어 새로고침을 멈췄어요.'));
    location.reload();
  };
  const syncFocus=()=>queueMicrotask(publishMiniBar);
  window.addEventListener('focus',syncFocus);
  window.addEventListener('blur',syncFocus);
  document.addEventListener('visibilitychange',syncFocus);
  document.addEventListener('close',syncFocus,true);
}
function notificationsOn(){
  const setting=localStorage.getItem('desks.notify');
  return setting==='on' || (nativeNotifications && setting===null);
}
function openNotice(desk,run){
  navigate(desk);
  document.getElementById('turn-'+run)?.scrollIntoView({block:'start'});
  if(openQuestion()) $('#message')?.focus();
}
function notifyChanges(previous,next){
  const old=new Map(previous.runs.map(r=>[r.id,r.status]));
  const oldSteps=new Map(previous.designSteps?.map(s=>[s.id,s]));
  const inDrawer=new Set(next.tasks.filter(task=>task.deferredAt).map(task=>task.id));
  for(const r of next.runs){
    if(inDrawer.has(r.deskId))continue;
    if(r.status==='running' && isStaged(r.purpose)){
      for(const step of currentDesignSteps(r,next)){
        if(step.status!=='question' && step.status!=='failed')continue;
        const prior=oldSteps.get(step.id);
        if(prior?.attempt===step.attempt && prior.status===step.status)continue;
        const label=step.status==='failed'?tr("재시도 필요"):step.issueCount?tr("쟁점 결정 필요"):tr("질문 대기");
        showRunNotice(next,r,step.provider,tr(purposes[r.purpose])+' · '+label,
          (step.status==='failed'?tr('작업 공책에서 실패한 단계를 확인하세요.'):tr('작업 공책에서 질문에 답해 주세요.')),'step.'+step.id+'.'+step.attempt);
      }
      continue;
    }
    const b=r.purpose==='agreedBuild'&&next.builds?.find(b=>b.runId===r.id);
    const notice=buildAttention(b)?b:null;
    const prior=notice&&previous.builds?.find(b=>b.runId===r.id);
    if(notice?(prior?.attentionId===b.attentionId||!prior&&r.status==='completed'&&old.get(r.id)==='completed'):(!['completed','question','failed','uncertain'].includes(r.status) || old.get(r.id)===r.status))continue;
    const label=tr(notice?.label)||{completed:outcomeNames[r.outcome]||tr("응답 완료"),question:tr("결정 필요"),failed:tr("실행 실패"),uncertain:tr("종료 확인 필요")}[r.status];
    const body=notice?.message || next.questions.find(q=>q.runId===r.id)?.text || tr("작업 공책에서 결과를 확인하세요.");
    showRunNotice(next,r,r.provider,label,body,notice?notice.phase+'.'+notice.attentionId:r.status);
  }
}
function showRunNotice(snapshot,run,provider,label,body,eventId){
  const desk=snapshot.tasks.find(t=>t.id===run.deskId);
  if(!desk) return;
  const title=taskTitle(desk)+' · '+(names[provider]||provider)+' '+label;
  if(document.visibilityState==='visible' && document.hasFocus()){
    toast(title);
    if(!nativeNotifications)return;
  }
  if(!notificationsOn() || (!nativeNotifications && (!window.Notification || Notification.permission!=='granted')))return;
  const key='desks.notice.'+run.id+'.'+eventId;
  const show=()=>{
    if(localStorage.getItem(key))return;
    if(nativeNotifications){
      window.chrome.webview.postMessage({type:'runNotice',title,body,desk:run.deskId,run:run.id});
    }else{
      const n=new Notification(title,{tag:key,body});
      n.onclick=()=>{window.focus();openNotice(run.deskId,run.id);n.close();};
    }
    localStorage.setItem(key,'1');
  };
  if(navigator.locks) navigator.locks.request(key,show).catch(()=>{});else show();
}
function notificationLabel(){$('#notifications').textContent=notificationsOn()?tr("알림 끄기"):tr("알림 켜기");}
$('#notifications').onclick=async()=>{
  if(notificationsOn())localStorage.setItem('desks.notify','off');
  else if(nativeNotifications || (window.Notification && await Notification.requestPermission()==='granted'))localStorage.setItem('desks.notify','on');
  else toast(tr("브라우저의 사이트 설정에서 알림을 허용해 주세요."));
  notificationLabel();
};
notificationLabel();
window.chrome?.webview?.addEventListener('message', event => {
  if(event.data==='office' && !$('#modal').open) navigate('office');
  if(event.data?.type==='openNotice'){
    openNotice(event.data.desk,event.data.run);
    window.chrome.webview.postMessage({type:'notebookOpened',desk:event.data.desk});
  }
  if(event.data?.type==='openMiniBarDesk'){
    const id=event.data.desk;
    if(state.tasks.some(t=>t.id===id)) navigate(id);
    window.chrome.webview.postMessage({type:'notebookOpened',desk:id});
  }
});
$('#toggleNav').onclick=()=>{const open=document.body.classList.toggle('nav-open');$('#toggleNav').setAttribute('aria-expanded',String(open));};

async function setSeatCharactersHidden(hidden){
  await post('setSeatCharactersHidden',{hidden});
  await refresh(true);
}

const version=await fetch('/api/health',{cache:'no-store'}).then(r=>r.json()).catch(()=>null);
if(version && version.protocol!==37){
  $('#deskContent').textContent=tr("Desks 업데이트가 준비됐어요. 현재 작업이 끝나면 트레이에서 Desks를 종료하고 다시 열어 주세요. 서버를 따로 실행했다면 해당 콘솔에서 Ctrl+C로 종료해 주세요.");
  $('#addProject').disabled=true;$('#reprobe').disabled=true;$('#extensionsButton').disabled=true;
}else{
  ({decisionList:decisionQuestionsList,mountDecisionSteps,questionItems}=await import('./decision-steps.js'));
  const {bindExtensions}=await import('./extensions.js');
  let shortcutEntries=[], shortcutError;
  try{
    const {bindShortcutControls}=await import('./shortcut-controls.js');
    shortcutEntries=bindShortcutControls(()=>currentTask()?'desk':project()?'project':'office',
      el=>!el.matches('[data-action]') || actionAvailable(el),{desktop:nativeNotifications}).entries;
  }catch(error){shortcutError=error;}
  mentionCompletion=bindMentionCompletion($('#message'),$('#skillOptions'),$('#skillStatus'),kind=>{
    const task=currentTask(),provider=openQuestion()?.provider || task?.owner;
    if(kind==='file' || kind==='notebook')return task?new URLSearchParams({projectId:task.projectId,deskId:task.id}).toString():'';
    return task && provider?new URLSearchParams({projectId:task.projectId,deskId:task.id,provider}).toString():'';
  },()=>tasksOf(currentTask().projectId).filter(task=>task.id!==deskId).sort(recentTaskFirst).map(task=>{
    const [kind,label]=status(task.id,task.done);
    return {deskId:task.id,label:taskTitle(task),status:label,kind};
  }));
  const refreshExtensions=bindExtensions(post,()=>state.projects,()=>({...state.globalSettings,provider:state.providers.codex||{}}),
    settings=>Object.assign(state.globalSettings,settings),()=>refresh(true),{shortcutEntries,shortcutError});
  await refresh(true);
  void refreshUsage();
  setInterval(()=>{if(document.visibilityState==='visible')void refreshUsage();},300000);
  const events=new EventSource("/api/events");
  events.addEventListener('run-usage',event=>{
    if(output?.id===event.data)void loadRunUsage(output);
    if(all('runs').some(run=>run.id===event.data))scheduleRefresh();
  });
  events.addEventListener('open',()=>{void loadRunUsage(output);});
  events.addEventListener("extensions",refreshExtensions);
  events.addEventListener("open",refreshExtensions);
  let refreshTimer;
  events.addEventListener("error",()=>{
    $("#offline").textContent=tr("진행 상황 연결이 끊겨 다시 연결하고 있어요.");
    $("#offline").hidden=false;
  });
  events.addEventListener("open",()=>{if(!$("#offline").hidden)void refresh();$("#offline").hidden=true;});
  function scheduleRefresh(){
    if(refreshTimer) return;
    refreshTimer=setTimeout(()=>{refreshTimer=0;refresh();},150);
  }
  events.addEventListener("change",scheduleRefresh);
  setInterval(()=>{if((nativeNotifications || document.visibilityState==="visible") && events.readyState!==EventSource.OPEN) refresh();},4500);
  document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible"){refresh();void refreshUsage();}});
}
