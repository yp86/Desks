import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,rm,realpath} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../../test/fixtures/store.mjs';
import {createHash} from 'node:crypto';
import {batch} from '../../test/fixtures/backend.mjs';

const schema=db=>db.prepare('SELECT name,type,sql FROM sqlite_master ORDER BY name').all();
test('C# 새 공책과 이전 공책 복사본은 스키마·기록·단독 점유를 보존한다',async t=>{
  const base=await realpath(await mkdtemp(path.join(tmpdir(),'desks-csharp-store-')));
  t.after(()=>rm(base,{recursive:true,force:true,maxRetries:5}));
  const original=new Store(path.join(base,'old'),'ko-KR');
  const copy=path.join(base,'copy'),fresh=path.join(base,'fresh');
  const open=file=>batch('storage.open',[{file,locale:'en-US'}])[0];
  try {
    assert.deepEqual(open(fresh),{language:'en'});
    const legacySchema=schema(original.db);
    // Snapshot of the last JS store's sorted sqlite_master rows.
    assert.equal(legacySchema.length,120);
    assert.equal(createHash('sha256').update(JSON.stringify(legacySchema)).digest('hex'),
      '964e045fe247a3cc73a3e62630eb0534f5347bdbfc75b9521a0ef22f4b3650d7');
    const created=new DatabaseSync(fresh);
    try {assert.deepEqual(schema(created),legacySchema);} finally {created.close();}
    const {id:projectId}=original.createProject({folder:base});
    const {id:deskId}=original.createTask({projectId,name:'이관 전'});
    const {id}=original.submit({deskId,provider:'codex',prompt:'테스트',purpose:'implement',requestId:crypto.randomUUID()});
    original.claim();
    original.db.exec('ALTER TABLE cliUsage DROP COLUMN modelKind; DROP TABLE notebookSearchBodies');
    original.db.prepare('VACUUM INTO ?').run(copy);
    const owner=new DatabaseSync(copy+'.owner');
    owner.exec('BEGIN EXCLUSIVE');
    try { assert.match(open(copy).error,/이미 열려/); } finally {owner.close();}
    for(let i=0;i<2;i++){
      assert.deepEqual(open(copy),{language:'ko'});
      const db=new DatabaseSync(copy);
      try{
        assert.deepEqual(schema(db),legacySchema);
        assert.equal(db.prepare('SELECT status FROM runs WHERE id=?').get(id).status,'running');
        assert.equal(db.prepare('SELECT body FROM notebookSearchBodies').get().body,'테스트');
        assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
        assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
      }finally{db.close();}
    }
    assert.equal(original.db.prepare("SELECT name FROM sqlite_master WHERE name='notebookSearchBodies'").get(),undefined);
  } finally { original.close(); }
});

test('C# 검색 인덱스는 실제 표시할 문구를 사용하고 링크 주소와 실제 루트를 제외한다',()=>{
  const inputs=[
    {kind:'result',text:'**기능** [추가 제안서](docs/숨김.md) · 100%_ready &amp; 확인'},
    {kind:'request',text:'@[기획 | C:/숨겨진/작업폴더 | 자료/이전.md]를 확인\n~~~\n@[예시 | C:/코드안경로 | 샘플.md]\n~~~'},
    {kind:'question',text:'한글\n\n- [첫째](a.md)\n- 둘째'},
    {kind:'answer',text:'앞\n\n문장 뒤'},
  ];
  assert.deepEqual(batch('notebook.search',inputs),[
    '기능 추가 제안서 · 100%_ready & 확인',
    '@기획 · 자료/이전.md를 확인 ~~~ @[예시 | C:/코드안경로 | 샘플.md] ~~~',
    '한글 첫째 둘째','앞 문장 뒤',
  ]);
});
