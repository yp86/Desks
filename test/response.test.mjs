import test from 'node:test';
import assert from 'node:assert/strict';
import { canCompleteFileMention, createSkillMentions, fileMentionInput, fileMentionLabel, fileMentionLabelText, fileMentionsForPrompt, listBreak, progressText, promptBody, responseBody, tabEdit } from '../generated/notebook/response.js';
import { unit } from './fixtures/native-store.mjs';
const renderDocument=(...args)=>unit('renderDocument',...args);
import { getLanguage, setLanguage } from '../generated/language/i18n.js';
import { consensusLabel, outcomeNames } from '../generated/consensus/consensus-view.js';

test('파일 언급은 공백·괄호·구분 문자를 보존하고 원래 참고 폴더만 연다',()=>{
  const file={folder:'기획 | 초안',root:'D:\\문서 [기획]',path:'docs/검토 [1] ($test).md'};
  const mention=fileMentionInput(file),label='@기획 | 초안 · docs/검토 [1] ($test).md';
  const skills=createSkillMentions([{author:'user',text:mention}]);
  assert.equal(skills.names.size,0);
  assert.equal(fileMentionLabelText('보기 '+mention),'보기 '+label);
  const project={id:'p',referenceFolders:[{name:'바뀐 이름',path:'d:\\문서 [기획]'}]};
  assert.equal(fileMentionsForPrompt(mention,project.referenceFolders),'[참고 폴더 "바뀐 이름"의 파일 "docs/검토 [1] ($test).md"]');
  const html=promptBody('1. '+mention,skills,project);
  assert.ok(html.includes(label));
  const href=new URL(html.match(/href="([^"]+)"/)[1].replaceAll('&amp;','&'),'http://desks');
  assert.deepEqual(Object.fromEntries(href.searchParams),{projectId:'p',root:'d:\\문서 [기획]',path:file.path});
  project.referenceFolders=[{name:file.folder,path:'D:\\새 위치'}];
  const expired=fileMentionsForPrompt(mention,project.referenceFolders);
  assert.match(expired,/현재 열 수 없음/);
  assert.doesNotMatch(expired,/D:|새 위치/i);
  assert.equal(fileMentionsForPrompt(fileMentionInput({root:'project',path:'docs/공백 문서.md'}),[],'en'),'[Project file "docs/공백 문서.md"]');
  assert.equal(fileMentionsForPrompt('`'+mention+'`',project.referenceFolders),'`'+mention+'`');
  assert.match(promptBody(mention,skills,project),/현재 열 수 없음/);
  assert.doesNotMatch(promptBody(mention,skills,project),/<a /);
  assert.doesNotMatch(promptBody('`'+mention+'`',skills,project),/<a |현재 열 수 없음/);
});

test('언어 변경은 공책의 상태와 도구 설명에 적용하고 기존 본문과 좌석 이름을 보존한다', t=>{
  const previous=getLanguage();
  t.after(()=>setLanguage(previous));
  const step={provider:'codex',stage:'response',turn:2,status:'completed',verdict:'agree'};
  const names={codex:'사용자 좌석'};
  const text='완료 $sample',mentions=createSkillMentions([{author:'user',text}]);
  setLanguage('en');
  assert.equal(consensusLabel(step,names),'사용자 좌석 agrees to v2');
  assert.equal(outcomeNames.agreed,'Agreement reached');
  assert.match(promptBody(text,mentions),/완료 <span class="skill-mention" title="Skills?">\$sample<\/span>/);
  setLanguage('ko');
  assert.equal(consensusLabel(step,names),'사용자 좌석 v2 동의');
  assert.equal(outcomeNames.agreed,'합의 완료');
  assert.match(promptBody(text,mentions),/완료 <span class="skill-mention" title="스킬">\$sample<\/span>/);
});

test('파일 후보와 공책에서 코드 예시를 보존하고 현재 언어의 동명 참고 폴더를 구분한다',t=>{
  const previous=getLanguage();
  t.after(()=>setLanguage(previous));
  for(const [lang,folder,marker] of [['ko','프로젝트','참고 폴더'],['en','Project','reference folder']]){
    setLanguage(lang);
    const path='docs/guide.md',root='D:/specs';
    const projectFile={root:'project',folder:'',path},referenceFile={root,folder,path};
    const label=fileMentionLabel(projectFile),referenceLabel=fileMentionLabel(referenceFile);
    assert.equal(label,'@'+folder+' · '+path);
    assert.equal(referenceLabel,label+' ('+marker+')');
    assert.equal(fileMentionLabelText(fileMentionInput(referenceFile)),referenceLabel);
    assert.ok(promptBody(fileMentionInput(referenceFile),null,{id:'p',referenceFolders:[{name:folder,path:root}]}).includes(referenceLabel+'</a>'));
  }
  for(const text of ['~~~text\n @파일','````md\n```\n @파일','~~~text @파일','앞 `예시 @파일` 뒤','앞 ``예시 ` @파일``','앞 `쓰는 중 @파일']){
    assert.equal(canCompleteFileMention(text,text.indexOf('@')),false,text);
  }
  for(const text of ['@파일','~~~text\n예시\n~~~\n @파일','앞 `코드` 뒤 @파일']){
    assert.equal(canCompleteFileMention(text,text.indexOf('@')),true,text);
  }
});

test('문서 제목의 책갈피는 서식과 중복을 처리하고 문서마다 처음부터 부여한다', () => {
  const source = '## **설치** 방법\n\n## 설치 방법\n\n## 설치 방법-1\n\n## 설치 방법';
  const html = renderDocument(source,'project','docs');
  assert.deepEqual([...html.matchAll(/<h2 id="([^"]+)"/g)].map(match=>match[1]),
    ['설치-방법','설치-방법-1','설치-방법-1-1','설치-방법-2']);
  assert.equal(renderDocument(source,'project','docs'),html);
});

test('문서용 HTML은 정렬과 로컬 이미지만 선별하고 외부 이미지는 링크로 표시한다', () => {
  assert.match(renderDocument('<div align="center">\n\n<h1 style="color:red">Desks</h1>\n\n</div>','project',''),
    /<div align="center">\s*<h1>Desks<\/h1>\s*<\/div>/);
  const html = renderDocument('<p align="center" style="color:red"><img src="logo.png" width="96" alt="책 &amp; 펜"></p>\n\n<aside>메모</aside>\n\n![원격](https://example.org/banner.png)\n\n[![확대](small.png)](large.png)','project','docs');
  assert.match(html,/<p align="center">/);
  assert.match(html,/alt="책 &amp; 펜" width="96"/);
  assert.match(html,/&lt;aside&gt;메모&lt;\/aside&gt;/);
  assert.doesNotMatch(html,/style=|<img[^>]+src="https:|<a[^>]*><a /);
  assert.match(html,/<a href="https:\/\/example.org\/banner.png">원격<\/a>/);
  assert.match(html,/<a href="[^"]*large\.png"><img src="[^"]*small\.png&amp;preview=1"/);
});

test('목록 줄바꿈은 선택한 글과 현재 항목만 편집하고 코드 블록은 그대로 둔다',()=>{
  const value='- 앞선택뒤';
  assert.deepEqual(listBreak(value,3,5),{start:3,end:5,text:'\n- '});
  for(const value of ['일반 문단','1.5','~~~txt\n- 코드','````\n```\n1. 코드']){
    assert.equal(listBreak(value,value.length,value.length),null);
  }
  const prompt='- <항목>\n```\n- 그대로\n```\n2. 다음';
  const html=promptBody(prompt);
  assert.equal(html.match(/class="prompt-item"/g).length,2);
  assert.match(html,/&lt;항목&gt;/);
});

test('목록 Tab은 부모의 하위 번호를 이어 쓰고 Shift+Tab은 상위 번호로 복귀한다',()=>{
  function press(value,outdent=false){
    const edit=tabEdit(value,value.length,value.length,outdent);
    return edit ? value.slice(0,edit.start)+edit.text+value.slice(edit.end) : value;
  }
  const parent='9. 상위\n';
  const children=parent+'    1. 첫째\n    2. 둘째\n        - 세부\n';
  assert.equal(press(parent+'10. 본문'),parent+'    1. 본문');
  assert.equal(press(children+'10. '),children+'    3. ');
  assert.equal(press(children+'    3. ',true),children+'10. ');
  assert.equal(press('100. 상위\n101. '),'100. 상위\n     1. ');
  assert.equal(press('~~~\n1. 코드'),'~~~\n1. 코드    ');
});

test('AI 답변의 문단과 Markdown을 표시하고 링크와 HTML 입력을 제한한다', () => {
  const html = responseBody('## 결과\n\n- **중요**\n\n|이름|값|\n|---|---|\n|A|1|\n\n```js\na < b\n```\n\n첫 줄\n다음 줄\n\n[문서](https://example.org)\n\n<img src=x>\n\n[내용](javascript:void)\n\n![그림](https://example.org/pic)');
  for (const tag of ['h2','ul','strong','table','pre','code','br','p']) assert.match(html,new RegExp('<'+tag+'[ />]'));
  assert.match(html,/href="https:\/\/example.org\/"/);
  assert.match(html,/&lt;img src=x&gt;/);
  assert.doesNotMatch(html,/<img|javascript:/);
});

test('공책의 사용자 지시와 AI 답변에서 번호와 글머리표의 중첩 깊이를 유지한다', () => {
  const text='1. a\n2. b\n3. c\n    1. 자식\n        - 손자\n4. 다음';
  const markers=[...promptBody(text).matchAll(/class="prompt-item"><span>([^<]+)<\/span>/g)];
  assert.deepEqual(markers.map(match=>match[1]),['1. ','2. ','3. ','    1. ','        - ','4. ']);
  assert.match(responseBody(text),
    /<li>c<ol>\s*<li>자식<ul>\s*<li>손자<\/li>\s*<\/ul>\s*<\/li>\s*<\/ol>\s*<\/li>\s*<li>다음<\/li>/);
});

test('로컬 문서와 줄 번호를 현재 프로젝트 링크로 렌더링한다',()=>{
  const html=responseBody('[가이드](<docs/사용 가이드.md>) [코드](/E:/Desks/source.js:12) [파일](file:///E:/Desks/README.md) [차단](javascript:void)','desk');
  assert.match(html,/projectId=desk&amp;path=docs%2F%EC/);
  assert.match(html,/path=E%3A%2FDesks%2Fsource.js&amp;line=12#line/);
  assert.match(html,/path=E%3A%2FDesks%2FREADME.md/);
  assert.match(responseBody('![시안](file:///E:/Desks/docs/diagram%20one.png)','desk'),/<img[^>]+path=E%3A%2FDesks%2Fdocs%2Fdiagram(?:\+|%20)one\.png&amp;preview=1/);
  assert.doesNotMatch(html,/javascript:/);
  assert.match(responseBody('[빠른 시작](README.md#빠른-시작)','desk'),/path=README\.md#빠른-시작"/);
});

test('저장된 시안 링크와 Markdown 그림을 공책에 표시한다',()=>{
  const html=responseBody('**[겹화살표](concepts/fast-mode/01-chevrons.webp)**\n\n![속도계](<속도 계.GIF>)','desk');
  assert.equal((html.match(/<img /g)||[]).length,2);
  assert.match(html,/src="\/api\/project-file\?projectId=desk&amp;path=concepts%2Ffast-mode%2F01-chevrons.webp&amp;preview=1"/);
  assert.match(html,/alt="속도계"/);
  assert.doesNotMatch(responseBody('![외부](https://example.org/a.png) [외부](https://example.org/b.webp)','desk'),/<img /);
  assert.equal((responseBody('[![작은 그림](thumb.jpg)](full.jpg)','desk').match(/<img /g)||[]).length,1);
});

test('같은 답변은 항상 같은 HTML로 그리고 프로젝트별 링크는 구분한다',()=>{
  const text='[가이드](docs/guide.md)';
  const first=responseBody(text,'one');
  assert.equal(responseBody(text,'one'),first);
  assert.match(responseBody(text,'two'),/projectId=two/);
  assert.match(responseBody(text,'one','docs'),/path=docs%2Fdocs%2Fguide.md/);
  assert.doesNotMatch(responseBody(text),/<a /);
  assert.match(responseBody(text,'one'),/projectId=one&amp;path=docs%2Fguide.md"/);
});

test('같은 실행에서 지목하거나 읽은 스킬만 이름과 조사 사이까지 강조한다',()=>{
  const entries=[{author:'user',text:'1. $ibc-common-sync로 확인\n`$tools:write`와 $한글'}];
  const mentions=createSkillMentions(entries,['pdf','Multi Word','pdf']);
  const labels=html=>[...html.matchAll(/<span class="skill-mention"[^>]*>([^<]*)<\/span>/g)].map(match=>match[1]);
  assert.deepEqual(labels(promptBody(entries[0].text,mentions)),['$ibc-common-sync','$tools:write','$한글']);
  const text='ibc-common-sync로 `tools:write`와 pdf에서는 한글, Multi Word. pdfkit other pdf.js dir/pdf pdf/SKILL.md foo.pdf';
  for(const html of [progressText(text,mentions),responseBody(text,'p',undefined,'d',mentions)]){
    assert.deepEqual(labels(html),['ibc-common-sync','tools:write','pdf','한글','Multi Word']);
    assert.match(html,/ibc-common-sync<\/span>로/);
  }
  assert.equal(mentions.key,createSkillMentions(entries,['Multi Word','pdf']).key);
  assert.deepEqual(labels(responseBody('pdf, $tools:write',null,null,null,createSkillMentions([]))),['$tools:write']);
});

test('ASP.NET Core 표기는 같은 실행에 aspnet-core가 기록되면 강조한다',()=>{
  const text='ponytail과 **ASP.NET Core**를 적용합니다. aspnet-core도 사용할 수 있습니다.';
  const mentions=createSkillMentions([],['ponytail','aspnet-core']);
  const expected=/<span class="skill-mention"[^>]*>ASP\.NET Core<\/span>/;
  for(const html of [progressText(text,mentions),responseBody(text,null,null,null,mentions)]){
    assert.match(html,expected);
    assert.equal(html.match(/class="skill-mention"/g)?.length,3);
  }
  const otherRun=createSkillMentions([],['ponytail']);
  assert.doesNotMatch(progressText(text,otherRun),expected);
});

test('plugin:skill로 기록된 스킬은 본문의 skill 표기도 강조한다',()=>{
  const mentions=createSkillMentions([],['ponytail:ponytail']);
  const html=progressText('ponytail 스킬을 적용합니다. ponytail:ponytail도 같습니다.',mentions);
  assert.equal(html.match(/class="skill-mention"/g)?.length,2);
});

test('같은 실행에 ponytail-review가 기록되면 ponytail 리뷰 전체를 강조한다',()=>{
  const text='ponytail 리뷰 스킬을 적용해 검토하겠습니다.';
  const expected=/<span class="skill-mention"[^>]*>ponytail 리뷰<\/span> 스킬을/;
  for(const name of ['ponytail:ponytail-review','ponytail-review']){
    const mentions=createSkillMentions([],[name]);
    assert.match(progressText(text,mentions),expected);
    assert.match(responseBody(text,null,null,null,mentions),expected);
  }
  assert.doesNotMatch(progressText(text,createSkillMentions([],['ponytail:ponytail'])),expected);
});

test('코드 블록·경로·링크는 스킬로 수집하거나 꾸미지 않고 표시용 이모지 중복을 피한다',()=>{
  const text='~~~\n$ignored\n~~~\n`run $variable` [pdf](docs/$hidden) https://example.org/?x=$query\n$HOME $50.25 $env:Path\n`inline pdf` \n`$pdf`';
  const mentions=createSkillMentions([{author:'user',text}]);
  assert.equal(mentions.key,JSON.stringify(['pdf']));
  for(const html of [promptBody(text,mentions),progressText(text,mentions),responseBody(text,null,null,null,mentions)]){
    assert.equal(html.match(/class="skill-mention"/g)?.length,1);
  }
  const html=responseBody('📜 **pdf** &lt; `<img>` [pdf](docs/pdf.md)', 'p',null,'d',mentions);
  assert.doesNotMatch(html,/📜|<img>/);
  assert.match(html,/<strong><span class="skill-mention"/);
  assert.match(html,/<code>&lt;img&gt;<\/code>/);
  assert.match(html,/>pdf<\/a>/);
});
