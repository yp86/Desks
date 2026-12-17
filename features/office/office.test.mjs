import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultLayout,headroom,normalizeLayout} from '../../generated/office/layout.js';
import '../../generated/office/seat-corrections.js';
const {seatCorrection,seatCorrectionId,clampSeatCorrection}=globalThis.desksSeatCorrections;

test('저장한 좌석을 화면 안으로 맞추고 잘못된 항목은 기본 배치로 읽는다',()=>{
  const layout=normalizeLayout({codex:{x:-1,y:1.1,size:150},claude:{x:NaN,size:87}});
  assert.deepEqual(layout,{codex:{x:0,y:1,size:110},claude:{x:1,y:.5,size:90}});
  layout.codex.x=1;
  assert.equal(defaultLayout.codex.x,0);
  assert.deepEqual(normalizeLayout(null),defaultLayout);
  const taller=normalizeLayout({claude:{y:0,size:110}});
  assert.ok(headroom(taller)>headroom(defaultLayout));
});

test('좌석 보정은 캐릭터·버전·동작별로 분리하고 정수가 아닌 좌표는 무시한다',()=>{
  const id=seatCorrectionId('codex','v4','idle');
  const corrections={[id]:[1,10000]};
  assert.deepEqual(seatCorrection(corrections,id),[1,clampSeatCorrection(10000)]);
  assert.deepEqual(seatCorrection(corrections,seatCorrectionId('claude','v4','idle')),[0,0]);
  assert.deepEqual(seatCorrection({[id]:[.5,2]},id),[0,0]);
});
